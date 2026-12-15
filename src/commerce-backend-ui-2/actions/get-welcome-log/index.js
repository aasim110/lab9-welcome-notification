import stateLib from '@adobe/aio-lib-state';

const KEY = 'welcome-log';
const MAX_ENTRIES = 50;

function maskEmail(email) {
  if (typeof email !== 'string') return '***';
  const at = email.lastIndexOf('@');
  return at > 0 && at < email.length - 1 ? `${email[0]}***@${email.slice(at + 1)}` : '***';
}

export function createHandler({ initializeState }) {
  return async function getWelcomeLog() {
    try {
      const state = await initializeState();
      const stored = await state.get(KEY);
      const entries = stored?.value ? JSON.parse(stored.value) : [];
      if (!Array.isArray(entries)) throw new TypeError('Invalid welcome log');
      return {
        statusCode: 200,
        headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
        body: { entries: entries.slice(0, MAX_ENTRIES).map((entry) => ({
          entityId: entry.entityId,
          createdAt: entry.createdAt,
          sentAt: entry.sentAt,
          status: entry.status,
          maskedEmail: maskEmail(entry.email),
        })) },
      };
    } catch (error) {
      console.error(JSON.stringify({ operation: 'get_welcome_log',
        errorType: error instanceof Error ? error.name : 'UnknownError' }));
      return { statusCode: 500, body: { error: 'welcome_log_unavailable' } };
    }
  };
}

export const main = createHandler({ initializeState: () => stateLib.init() });
