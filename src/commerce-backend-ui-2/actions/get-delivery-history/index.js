import { resolveImsAuthParams } from '@adobe/aio-commerce-lib-auth';
import { openDb } from '../../../commerce-extensibility-1/lib/db.js';
import { COLLECTION, MAX_PAGE_SIZE, createHistory, decodeCursor } from '../../../commerce-extensibility-1/lib/delivery-history.js';
import { createKeyDeriver, parseCustomerId } from '../../../commerce-extensibility-1/lib/identity.js';

const DEFAULT_PAGE_SIZE = 20;

const reply = (statusCode, body) => ({
  statusCode, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' }, body,
});

function parseLimit(value) {
  if (value === undefined) return DEFAULT_PAGE_SIZE;
  if ((typeof value !== 'string' && typeof value !== 'number') || !/^[1-9][0-9]?$/.test(String(value))) return null;
  return Number(value) <= MAX_PAGE_SIZE ? Number(value) : null;
}

export function createHandler({ connectDb, ownOrgId }) {
  return async function getDeliveryHistory(params = {}) {
    let client;
    try {
      // Adobe's gateway validates the token; this also rejects callers acting for another organisation.
      if (params.__ow_headers?.['x-gw-ims-org-id'] !== ownOrgId(params)) return reply(403, { error: 'forbidden' });

      const id = parseCustomerId(params.customerId);
      if (!id) return reply(400, { error: 'invalid_customer_id' });
      const limit = parseLimit(params.limit);
      if (!limit) return reply(400, { error: 'invalid_limit' });
      const cursor = params.cursor === undefined ? null : decodeCursor(params.cursor);
      if (params.cursor !== undefined && !cursor) return reply(400, { error: 'invalid_cursor' });

      const customerKey = createKeyDeriver(params.CUSTOMER_KEY_SECRET).customerKey(id);
      client = await connectDb(params);
      const page = await createHistory(client.collection(COLLECTION)).list({ customerKey, limit, cursor });
      return reply(200, { attempts: page.attempts.map((row) => ({
        attemptId: row.attempt_id, status: row.status, eventAt: row.event_at,
        completedAt: row.completed_at ?? null, captureId: row.capture_id ?? null,
        errorCategory: row.error_category ?? null,
      })), nextCursor: page.nextCursor });
    } catch (error) {
      console.error(JSON.stringify({ operation: 'get_delivery_history',
        errorType: error instanceof Error ? error.name : 'UnknownError' }));
      return reply(500, { error: 'delivery_history_unavailable' });
    } finally {
      try {
        await client?.close();
      } catch {
        console.warn(JSON.stringify({ operation: 'get_delivery_history', phase: 'close' }));
      }
    }
  };
}

export const main = createHandler({
  connectDb: openDb,
  ownOrgId: (params) => resolveImsAuthParams(params).imsOrgId,
});
