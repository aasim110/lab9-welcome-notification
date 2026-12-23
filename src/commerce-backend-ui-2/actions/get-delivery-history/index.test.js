import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from './index.js';
import { createKeyDeriver } from '../../../commerce-extensibility-1/lib/identity.js';
import { createFakeDb, dbError } from '../../../../test/fake-db.js';

const SECRET = 'unit-test-only-not-a-real-secret-value';
const keys = createKeyDeriver(SECRET);
const request = (params) => ({ CUSTOMER_KEY_SECRET: SECRET, __ow_headers: { 'x-gw-ims-org-id': 'own@AdobeOrg' }, ...params });

function setup(count = 0) {
  const db = createFakeDb();
  for (let i = 0; i < count; i++) {
    const eventAt = new Date(Date.UTC(2026, 0, 1 + Math.floor(i / 2))).toISOString(); // Pairs share a timestamp.
    db.docs.push({ _id: i, attempt_id: keys.attemptId(`${i}`, eventAt), customer_key: keys.customerKey('123'),
      event_at: eventAt, received_at: eventAt, completed_at: eventAt, status: 'delivered', capture_id: `c${i}`,
      error_category: null, email: 'person@example.com' });
  }
  return { db, handler: createHandler({ connectDb: db.connect, ownOrgId: () => 'own@AdobeOrg' }) };
}

test('no history is an empty 200, while a database failure is an explicit 500', async () => {
  const { handler, db } = setup();
  const empty = await handler(request({ customerId: '123' }));
  assert.deepEqual([empty.statusCode, empty.body], [200, { attempts: [], nextCursor: null }]);
  assert.equal(empty.headers['cache-control'], 'no-store');
  for (const phase of ['find', 'connect']) {
    db.fail.clear();
    db.fail.set(phase, dbError('person@example.com'));
    const failed = await handler(request({ customerId: '123' }));
    assert.deepEqual([failed.statusCode, failed.body], [500, { error: 'delivery_history_unavailable' }]);
  }
  assert.equal(db.stats.connected, db.stats.closed);
});

test('returns only approved fields, for the requested customer only', async () => {
  const { handler } = setup(1);
  const { body } = await handler(request({ customerId: 123 }));
  assert.deepEqual(Object.keys(body.attempts[0]).sort(),
    ['attemptId', 'captureId', 'completedAt', 'errorCategory', 'eventAt', 'status']);
  assert.ok(!JSON.stringify(body).includes(keys.customerKey('123')));
  assert.deepEqual((await handler(request({ customerId: '124' }))).body.attempts, []);
});

test('pages newest first with no gaps or repeats, even across equal timestamps', async () => {
  const { handler } = setup(7);
  const seen = [];
  let cursor;
  do {
    const { body } = await handler(request({ customerId: '123', limit: '3', ...(cursor ? { cursor } : {}) }));
    assert.ok(body.attempts.length <= 3);
    seen.push(...body.attempts);
    cursor = body.nextCursor;
  } while (cursor);
  assert.equal(new Set(seen.map(({ attemptId }) => attemptId)).size, 7);
  assert.deepEqual(seen.map(({ eventAt }) => eventAt), seen.map(({ eventAt }) => eventAt).toSorted().reverse());
});

test('rejects invalid IDs, limits and cursors without opening the database', async () => {
  const { handler, db } = setup(1);
  for (const [params, error] of [
    [{}, 'invalid_customer_id'], [{ customerId: { $ne: null } }, 'invalid_customer_id'], [{ customerId: ['1'] }, 'invalid_customer_id'],
    [{ customerId: 'person@example.com' }, 'invalid_customer_id'],
    [{ customerId: '1', limit: '0' }, 'invalid_limit'], [{ customerId: '1', limit: '51' }, 'invalid_limit'],
    [{ customerId: '1', limit: { $gt: 1 } }, 'invalid_limit'],
    [{ customerId: '1', cursor: 'nope' }, 'invalid_cursor'], [{ customerId: '1', cursor: { $gt: '' } }, 'invalid_cursor'],
  ]) {
    const result = await handler(request(params));
    assert.deepEqual([result.statusCode, result.body], [400, { error }]);
  }
  assert.equal(db.stats.connected, 0);
});

test('refuses a caller acting for a different or missing organisation', async () => {
  const { handler, db } = setup(1);
  for (const headers of [undefined, {}, { 'x-gw-ims-org-id': 'other@AdobeOrg' }]) {
    assert.equal((await handler(request({ customerId: '123', __ow_headers: headers }))).statusCode, 403);
  }
  assert.equal(db.stats.connected, 0);
});
