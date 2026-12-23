/**
 * @typedef {{ attemptId: string, customerKey: string, eventAt: string }} Attempt
 * @typedef {{ attempt_id: string, customer_key: string, event_at: string, received_at: string,
 *   status: 'received' | 'delivered' | 'failed', completed_at: string | null,
 *   capture_id: string | null, error_category: string | null }} HistoryRow
 * @typedef {{ eventAt: string, attemptId: string }} Cursor
 */

export const COLLECTION = 'welcome_delivery_history';
export const LEASE_MS = 180_000; // Longer than the handler's 120 s limit, so a live worker keeps its claim.
export const MAX_PAGE_SIZE = 50;

export const INDEXES = [
  { spec: { attempt_id: 1 }, options: { name: 'uq_attempt_id', unique: true } },
  { spec: { customer_key: 1, event_at: -1, attempt_id: -1 }, options: { name: 'ix_customer_event_time' } },
];

const HEX_64 = /^[a-f0-9]{64}$/;
const PROJECTION = { _id: 0, attempt_id: 1, status: 1, event_at: 1, completed_at: 1, capture_id: 1, error_category: 1 };

/** @param {unknown} value */
function assertKey(value) {
  if (typeof value !== 'string' || !HEX_64.test(value)) throw new TypeError('Invalid history key');
}

/** @param {any} error */
function isDuplicateKey(error) {
  return error?.name === 'DbError' && /E11000|duplicate key/i.test(error.message ?? '');
}

/**
 * Append-only attempt history: one document per deterministic attempt, no delete path, and only the
 * attempt's own status moves forward.
 * @param {any} collection An aio-lib-db collection.
 */
export function createHistory(collection, now = () => new Date()) {
  return {
    /** Atomically decides which delivery may send. Returns 'owned', 'delivered' or 'in_progress'.
     * @param {Attempt} attempt */
    async claim({ attemptId, customerKey, eventAt }) {
      assertKey(attemptId);
      assertKey(customerKey);
      const receivedAt = now().toISOString();
      const insert = () => collection.findOneAndUpdate({ attempt_id: attemptId }, {
        $setOnInsert: { attempt_id: attemptId, customer_key: customerKey, event_at: eventAt,
          status: 'received', received_at: receivedAt, completed_at: null, capture_id: null, error_category: null },
      }, { upsert: true, returnDocument: 'before' });

      let existing;
      try {
        existing = await insert();
      } catch (error) {
        if (!isDuplicateKey(error)) throw error;
        existing = await insert(); // Lost a concurrent insert: the document now exists.
      }
      if (!existing) return { result: 'owned' };
      if (existing.status === 'delivered') {
        return { result: 'delivered', captureId: existing.capture_id, completedAt: existing.completed_at };
      }
      const stale = existing.status === 'received' &&
        now().getTime() - Date.parse(existing.received_at) > LEASE_MS;
      if (existing.status !== 'failed' && !stale) return { result: 'in_progress' };

      // Compare-and-set: only one retry can take over a failed or abandoned attempt.
      const taken = await collection.findOneAndUpdate(
        { attempt_id: attemptId, status: existing.status, received_at: existing.received_at },
        { $set: { status: 'received', received_at: receivedAt, completed_at: null, error_category: null } },
        { returnDocument: 'after' },
      );
      return { result: taken ? 'owned' : 'in_progress' };
    },

    /** Idempotent, so a redelivery can repair history after a database outage.
     * @param {Attempt & { captureId: string, completedAt: string }} result */
    async markDelivered({ attemptId, customerKey, eventAt, captureId, completedAt }) {
      assertKey(attemptId);
      assertKey(customerKey);
      await collection.updateOne({ attempt_id: attemptId }, {
        $set: { status: 'delivered', capture_id: captureId, completed_at: completedAt, error_category: null },
        $setOnInsert: { customer_key: customerKey, event_at: eventAt, received_at: completedAt },
      }, { upsert: true });
    },

    /** @param {{ attemptId: string, errorCategory: string }} failure */
    async markFailed({ attemptId, errorCategory }) {
      assertKey(attemptId);
      await collection.updateOne({ attempt_id: attemptId, status: 'received' },
        { $set: { status: 'failed', error_category: errorCategory, completed_at: now().toISOString() } });
    },

    /** @param {{ customerKey: string, limit: number, cursor?: Cursor | null }} query */
    async list({ customerKey, limit, cursor }) {
      assertKey(customerKey);
      const filter = { customer_key: customerKey, ...(cursor ? { $or: [
        { event_at: { $lt: cursor.eventAt } },
        { event_at: cursor.eventAt, attempt_id: { $lt: cursor.attemptId } },
      ] } : {}) };
      const rows = await collection.find(filter).project(PROJECTION)
        .sort({ event_at: -1, attempt_id: -1 }).limit(limit + 1).toArray();
      if (!Array.isArray(rows)) throw new TypeError('Invalid history response');
      /** @type {HistoryRow[]} */
      const attempts = rows.slice(0, limit);
      return { attempts, nextCursor: rows.length > limit ? encodeCursor(attempts[limit - 1]) : null };
    },
  };
}

/** @param {HistoryRow} row */
function encodeCursor(row) {
  return Buffer.from(JSON.stringify([row.event_at, row.attempt_id])).toString('base64url');
}

/**
 * Returns null for anything that is not a cursor this module could have produced.
 * @param {unknown} value
 * @returns {Cursor | null}
 */
export function decodeCursor(value) {
  if (typeof value !== 'string' || value.length > 200 || !/^[A-Za-z0-9_-]+$/.test(value)) return null;
  try {
    const decoded = JSON.parse(Buffer.from(value, 'base64url').toString('utf8'));
    if (!Array.isArray(decoded) || decoded.length !== 2) return null;
    const [eventAt, attemptId] = decoded;
    if (typeof eventAt !== 'string' || new Date(eventAt).toISOString() !== eventAt ||
        typeof attemptId !== 'string' || !HEX_64.test(attemptId)) return null;
    return { eventAt, attemptId };
  } catch {
    return null;
  }
}
