import stateLib from '@adobe/aio-lib-state';
import { initialize, getConfigurationByKey, byCodeAndLevel } from '@adobe/aio-commerce-lib-config';
import schema from '../../../commerce-configuration-1/.generated/configuration-schema.json' with { type: 'json' };

const DEFAULT_CAPTURE_URL = 'https://aisenseapi.com/services/v1/webhook_capture';
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 8000;
const LOCK_TTL_SECONDS = 60;
const WELCOMED_TTL_SECONDS = 2592000;
const WELCOME_LOG_KEY = 'welcome-log';
const WELCOME_LOG_LIMIT = 50;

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

// Only decimal customer identifiers are admitted into State keys; neither keys nor values are logged.
function customerId(id) {
  if ((typeof id !== 'string' && typeof id !== 'number') ||
      !/^[1-9][0-9]*$/.test(String(id)) ||
      !Number.isSafeInteger(Number(id))) return null;
  return String(Number(id));
}

// A best-effort convenience log; this single-key read/modify/write is not an atomic audit trail.
async function appendWelcomeLog(state, id, value, status) {
  try {
    const current = await state.get(WELCOME_LOG_KEY);
    const parsed = current?.value ? JSON.parse(current.value) : [];
    if (!Array.isArray(parsed)) throw new TypeError('Invalid welcome log');
    const entry = {
      entityId: Number(id), email: value.email, createdAt: value.created_at,
      sentAt: new Date().toISOString(), status,
    };
    await state.put(WELCOME_LOG_KEY, JSON.stringify([entry, ...parsed].slice(0, WELCOME_LOG_LIMIT)),
      { ttl: WELCOMED_TTL_SECONDS });
  } catch (error) {
    logFailure('welcome_log', error);
  }
}

// Dependencies are injected for isolated tests; the Runtime export uses the Adobe SDKs.
export function createHandler({ initializeConfig, readConfig, globalScope, configurationSchema, fetchImpl, initializeState }) {
  return async function handleCustomerWelcome(params) {
    const value = params?.data?.value;
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      return { statusCode: 400, body: { error: 'invalid_event' } };
    }
    if (typeof value.created_at !== 'string' || !value.created_at.trim() ||
        typeof value.updated_at !== 'string' || !value.updated_at.trim()) {
      return skipValidation('missing_timestamps');
    }
    if (value.created_at !== value.updated_at) {
      return skipValidation('update');
    }
    const id = customerId(value.id ?? value.entity_id);
    if (!id) return skipValidation('missing_customer_id');
    if (typeof value.email !== 'string' ||
        !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) {
      return skipValidation('missing_email');
    }

    const welcomedKey = `welcomed-${id}`;
    const inProgressKey = `in-progress-${id}`;
    let state;
    try {
      state = await initializeState();
      if (await state.get(welcomedKey)) {
        await appendWelcomeLog(state, id, value, 'skipped');
        return { statusCode: 200, body: { skipped: true, reason: 'already_welcomed' } };
      }
      if (await state.get(inProgressKey)) {
        await appendWelcomeLog(state, id, value, 'skipped');
        return { statusCode: 200, body: { skipped: true, reason: 'in_progress' } };
      }
      await state.put(inProgressKey, JSON.stringify({ lockedAt: new Date().toISOString() }),
        { ttl: LOCK_TTL_SECONDS });
    } catch (error) {
      logFailure('state', error);
      return { statusCode: 500, body: { error: 'state_error' } };
    }

    let captureUrl;
    try {
      await initializeConfig({ schema: configurationSchema });
      const { config } = await readConfig('webhook_capture_base_url', globalScope('global', 'global'));
      captureUrl = config?.value ?? DEFAULT_CAPTURE_URL;
      if (!secureUrl(captureUrl)) throw new Error('Invalid capture URL');
    } catch (error) {
      logFailure('configuration', error);
      return { statusCode: 500, body: { error: 'configuration_error' } };
    }

    let phase = 'capture_session';
    let captureId;
    try {
      const response = await postWithRetry(fetchImpl, captureUrl, undefined, phase);
      const session = await response.json();
      const update = secureUrl(session?.update_url);
      if (typeof session?.capture_id !== 'string' || !session.capture_id.trim() ||
          !update || update.origin !== new URL(captureUrl).origin) {
        throw new Error('Invalid capture session response');
      }
      captureId = session.capture_id;
      phase = 'send_welcome';
      await postWithRetry(fetchImpl, session.update_url, {
        email: value.email,
        created_at: value.created_at,
      }, phase, captureId);
    } catch (error) {
      logFailure(phase, error, captureId);
      await appendWelcomeLog(state, id, value, 'failed');
      return { statusCode: 502, body: { error: 'welcome_notification_failed' } };
    }

    try {
      await state.put(welcomedKey, JSON.stringify({ welcomedAt: new Date().toISOString() }),
        { ttl: WELCOMED_TTL_SECONDS });
    } catch (error) {
      logFailure('state', error);
      return { statusCode: 500, body: { error: 'state_error' } };
    }
    await appendWelcomeLog(state, id, value, 'sent');
    return { statusCode: 200, body: { capture_id: captureId } };
  };
}

export const main = createHandler({
  initializeConfig: initialize,
  readConfig: getConfigurationByKey,
  globalScope: byCodeAndLevel,
  configurationSchema: schema,
  fetchImpl: (...args) => fetch(...args),
  initializeState: () => stateLib.init(),
});
