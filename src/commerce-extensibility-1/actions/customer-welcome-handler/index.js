import stateLib from '@adobe/aio-lib-state';
import { initialize, getConfigurationByKey, byCodeAndLevel } from '@adobe/aio-commerce-lib-config';
import schema from '../../../commerce-configuration-1/.generated/configuration-schema.json' with { type: 'json' };
import { openDb } from '../../lib/db.js';
import { COLLECTION, LEASE_MS, createHistory } from '../../lib/delivery-history.js';
import { createKeyDeriver, parseCustomerId, parseEventTime } from '../../lib/identity.js';

const DEFAULT_CAPTURE_URL = 'https://aisenseapi.com/services/v1/webhook_capture';
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 8000;
const RECEIVED_TTL_SECONDS = LEASE_MS / 1000;
const RESULT_TTL_SECONDS = 2592000;
const CAPTURE_ID = /^[A-Za-z0-9._:-]{1,128}$/;

function logFailure(phase, error, captureId) {
  console.error(JSON.stringify({
    operation: 'customer_welcome',
    phase,
    ...(captureId ? { capture_id: captureId } : {}),
    errorType: error instanceof Error ? error.name : 'UnknownError',
  }));
}

function skipValidation(reason) {
  console.info(JSON.stringify({ operation: 'customer_welcome', phase: 'validation', reason }));
  return { statusCode: 200, body: { skipped: true, reason } };
}

function isTransient(error) {
  return error?.name === 'TimeoutError' || error?.name === 'AbortError' ||
    error?.name === 'TypeError' || error?.name === 'TransientHttpError';
}

/** A fixed vocabulary, so upstream text can never reach storage. */
function errorCategory(error) {
  if (error?.name === 'TimeoutError' || error?.name === 'AbortError') return 'timeout';
  if (error?.name === 'TransientHttpError' || error?.name === 'TypeError') return 'upstream_unavailable';
  if (error?.name === 'HttpError') return 'upstream_rejected';
  return 'invalid_upstream_response';
}

async function postWithRetry(fetchImpl, url, body, phase, captureId) {
  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    try {
      const response = await fetchImpl(url, {
        method: 'POST',
        redirect: 'error',
        ...(body === undefined ? { body: '' } : {
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        }),
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
      if (!response.ok) {
        const error = new Error('External request failed');
        error.name = [502, 503, 504].includes(response.status) ? 'TransientHttpError' : 'HttpError';
        throw error;
      }
      return response;
    } catch (error) {
      logFailure(phase, error, captureId);
      if (attempt === MAX_ATTEMPTS || !isTransient(error)) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * 2 ** (attempt - 1)));
    }
  }
}

function secureUrl(rawUrl) {
  if (typeof rawUrl !== 'string' || !rawUrl.trim()) return null;
  try {
    const url = new URL(rawUrl);
    return url.protocol === 'https:' && !url.username && !url.password &&
      !url.hash && !url.search ? url : null;
  } catch {
    return null;
  }
}

// Dependencies are injected for isolated tests; the Runtime export uses the Adobe SDKs.
export function createHandler({ initializeConfig, readConfig, globalScope, configurationSchema, fetchImpl,
  initializeState, connectDb, now = () => new Date() }) {
  return async function handleCustomerWelcome(params) {
    const value = params?.data?.value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { statusCode: 400, body: { error: 'invalid_event' } };
    }
    const eventAt = parseEventTime(value.created_at);
    if (!eventAt || !parseEventTime(value.updated_at)) return skipValidation('missing_timestamps');
    if (value.created_at !== value.updated_at) return skipValidation('update');
    const id = parseCustomerId(value.id ?? value.entity_id);
    if (!id) return skipValidation('missing_customer_id');
    if (typeof value.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) {
      return skipValidation('missing_email');
    }

    let attempt;
    try {
      const keys = createKeyDeriver(params.CUSTOMER_KEY_SECRET);
      attempt = { attemptId: keys.attemptId(id, eventAt), customerKey: keys.customerKey(id), eventAt };
    } catch (error) {
      logFailure('configuration', error);
      return { statusCode: 500, body: { error: 'configuration_error' } };
    }

    const stateKey = `delivery-${attempt.attemptId}`;
    let state;
    let current;
    try {
      state = await initializeState();
      const stored = await state.get(stateKey);
      current = stored?.value ? JSON.parse(stored.value) : null;
    } catch (error) {
      logFailure('state', error);
      return { statusCode: 500, body: { error: 'state_error' } };
    }
    const saveState = (record, ttl) => state.put(stateKey, JSON.stringify(record), { ttl });

    let captureUrl;
    if (current?.status !== 'delivered') {
      try {
        await initializeConfig({ schema: configurationSchema });
        const { config } = await readConfig('webhook_capture_base_url', globalScope('global', 'global'));
        captureUrl = config?.value ?? DEFAULT_CAPTURE_URL;
        // A merchant who clears the field has turned the notification off; that is not an error to retry.
        if (typeof captureUrl === 'string' && !captureUrl.trim()) return skipValidation('webhook_disabled');
        if (!secureUrl(captureUrl)) throw new Error('Invalid capture URL');
      } catch (error) {
        logFailure('configuration', error);
        return { statusCode: 500, body: { error: 'configuration_error' } };
      }
    }

    let client;
    try {
      client = await connectDb(params);
      const history = createHistory(client.collection(COLLECTION), now);

      if (current?.status === 'delivered') {
        // Already sent: never send again, only make sure history agrees with State.
        await history.markDelivered({ ...attempt, captureId: current.capture_id, completedAt: current.completed_at });
        return { statusCode: 200, body: { skipped: true, reason: 'already_welcomed' } };
      }

      const claim = await history.claim(attempt);
      if (claim.result === 'in_progress') {
        return { statusCode: 200, body: { skipped: true, reason: 'in_progress' } };
      }
      if (claim.result === 'delivered') {
        // State expired or its write failed; restore it from history.
        await bestEffort('state', () => saveState({ status: 'delivered', capture_id: claim.captureId,
          completed_at: claim.completedAt }, RESULT_TTL_SECONDS));
        return { statusCode: 200, body: { skipped: true, reason: 'already_welcomed' } };
      }

      try {
        await saveState({ status: 'received' }, RECEIVED_TTL_SECONDS);
      } catch (error) {
        logFailure('state', error);
        // Nothing was sent, so release the claim for the retry.
        await bestEffort('history', () => history.markFailed({ ...attempt, errorCategory: 'state_unavailable' }));
        return { statusCode: 500, body: { error: 'state_error' } };
      }
      return await send({ fetchImpl, captureUrl, value, attempt, history, saveState, now });
    } catch (error) {
      logFailure('history', error);
      return { statusCode: 500, body: { error: 'history_error' } };
    } finally {
      if (client) await bestEffort('history_close', () => client.close());
    }
  };
}

async function bestEffort(phase, operation) {
  try {
    await operation();
    return true;
  } catch (error) {
    logFailure(phase, error);
    return false;
  }
}

async function send({ fetchImpl, captureUrl, value, attempt, history, saveState, now }) {
  let phase = 'capture_session';
  let captureId;
  try {
    const response = await postWithRetry(fetchImpl, captureUrl, undefined, phase);
    const session = await response.json().catch(() => null);
    const update = secureUrl(session?.update_url);
    if (typeof session?.capture_id !== 'string' || !CAPTURE_ID.test(session.capture_id) ||
        !update || update.origin !== new URL(captureUrl).origin) {
      throw new Error('Invalid capture session response');
    }
    captureId = session.capture_id;
    phase = 'send_welcome';
    await postWithRetry(fetchImpl, session.update_url,
      { email: value.email, created_at: value.created_at }, phase, captureId);
  } catch (error) {
    logFailure(phase, error, captureId);
    const category = errorCategory(error);
    await bestEffort('state', () => saveState({ status: 'failed', error_category: category }, RESULT_TTL_SECONDS));
    await bestEffort('history', () => history.markFailed({ ...attempt, errorCategory: category }));
    return { statusCode: 502, body: { error: 'welcome_notification_failed' } };
  }

  // Record both independently: either one alone is enough to stop a second send.
  const completedAt = now().toISOString();
  const stateSaved = await bestEffort('state', () =>
    saveState({ status: 'delivered', capture_id: captureId, completed_at: completedAt }, RESULT_TTL_SECONDS));
  const historySaved = await bestEffort('history', () =>
    history.markDelivered({ ...attempt, captureId, completedAt }));
  if (!stateSaved) return { statusCode: 500, body: { error: 'state_error' } };
  if (!historySaved) return { statusCode: 500, body: { error: 'history_error' } };
  return { statusCode: 200, body: { capture_id: captureId } };
}

export const main = createHandler({
  initializeConfig: initialize,
  readConfig: getConfigurationByKey,
  globalScope: byCodeAndLevel,
  configurationSchema: schema,
  fetchImpl: (...args) => fetch(...args),
  initializeState: () => stateLib.init(),
  connectDb: openDb,
});
