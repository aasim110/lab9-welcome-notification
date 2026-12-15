import { initialize, getConfigurationByKey, byCodeAndLevel } from '@adobe/aio-commerce-lib-config';
import schema from '../../../commerce-configuration-1/.generated/configuration-schema.json' with { type: 'json' };

const DEFAULT_CAPTURE_URL = 'https://aisenseapi.com/services/v1/webhook_capture';
const MAX_ATTEMPTS = 3;
const REQUEST_TIMEOUT_MS = 8000;

function logFailure(phase, error, captureId) {
  console.error(JSON.stringify({
    operation: 'customer_welcome',
    phase,
    ...(captureId ? { capture_id: captureId } : {}),
    errorType: error instanceof Error ? error.name : 'UnknownError',
  }));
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

// Dependencies are injected for isolated tests; the Runtime export below always uses the SDK.
export function createHandler({ initializeConfig, readConfig, globalScope, configurationSchema, fetchImpl }) {
  return async function handleCustomerWelcome(params) {
    const value = params?.data?.value;
    if (!value || typeof value !== 'object' ||
        typeof value.created_at !== 'string' || !value.created_at.trim() ||
        typeof value.updated_at !== 'string' || !value.updated_at.trim()) {
      return { statusCode: 400, body: { error: 'invalid_event' } };
    }
    if (value.created_at !== value.updated_at) {
      return { statusCode: 200, body: { skipped: true, reason: 'update' } };
    }
    if (typeof value.email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.email)) {
      return { statusCode: 400, body: { error: 'invalid_event' } };
    }

    let captureUrl;
    try {
      await initializeConfig({ schema: configurationSchema });
      const { config } = await readConfig('webhook_capture_base_url', globalScope('global', 'global'));
      // An unset key returns null even though the schema has a default.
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
      return { statusCode: 200, body: { capture_id: captureId } };
    } catch (error) {
      logFailure(phase, error, captureId);
      return { statusCode: 502, body: { error: 'welcome_notification_failed' } };
    }
  };
}

export const main = createHandler({
  initializeConfig: initialize,
  readConfig: getConfigurationByKey,
  globalScope: byCodeAndLevel,
  configurationSchema: schema,
  fetchImpl: (...args) => fetch(...args),
});
