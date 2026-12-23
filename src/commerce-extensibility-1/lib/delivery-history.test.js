import test from 'node:test';
import assert from 'node:assert/strict';
import { createHistory, decodeCursor } from './delivery-history.js';
import { createKeyDeriver, parseCustomerId, parseEventTime } from './identity.js';
import { createFakeDb, dbError } from '../../../test/fake-db.js';

const keys = createKeyDeriver('unit-test-only-not-a-real-secret-value');
const at = '2026-10-08T17:00:00.000Z';
const attempt = { attemptId: keys.attemptId('123', at), customerKey: keys.customerKey('123'), eventAt: at };

test('keys are deterministic, distinct, and depend on the secret', () => {
  assert.equal(keys.attemptId('123', at), attempt.attemptId);
  assert.notEqual(keys.attemptId('124', at), attempt.attemptId);
  assert.notEqual(attempt.customerKey, attempt.attemptId);
  assert.notEqual(createKeyDeriver('another-unit-test-secret-of-32-chars').customerKey('123'), attempt.customerKey);
  assert.throws(() => createKeyDeriver('short'));
});

test('customer IDs and event times accept only validated scalars', () => {
  assert.equal(parseCustomerId(' 1'), null);
  for (const bad of [null, undefined, {}, [1], { $gt: 0 }, '0', '-1', '1.5', '1e3', '99999999999999999999']) {
    assert.equal(parseCustomerId(bad), null);
  }
  assert.equal(parseCustomerId(7), '7');
  assert.equal(parseEventTime('2026-10-08 17:00:00'), at);
  assert.equal(parseEventTime('2026-10-08T22:30:00+05:30'), at);
  for (const bad of ['', '2026-13-40 00:00:00', 'now', 5, {}]) assert.equal(parseEventTime(bad), null);
});

test('losing an insert race on the unique index is not treated as ownership', async () => {
  const db = createFakeDb();
  const real = db.collection.findOneAndUpdate;
  let raced = false;
  const collection = { ...db.collection, findOneAndUpdate: async (...args) => {
    if (!raced) { raced = true; await real(...args); throw dbError('E11000 duplicate key error'); }
    return real(...args);
  } };
  assert.equal((await createHistory(collection).claim(attempt)).result, 'in_progress');
  assert.equal(db.docs.length, 1);
});

test('a non-key value never reaches a filter', async () => {
  const history = createHistory(createFakeDb().collection);
  await assert.rejects(history.list({ customerKey: { $ne: null }, limit: 1 }), TypeError);
  await assert.rejects(history.claim({ ...attempt, attemptId: { $ne: null } }), TypeError);
});

test('tampered cursors are refused', () => {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  assert.deepEqual(decodeCursor(encode([at, attempt.attemptId])), { eventAt: at, attemptId: attempt.attemptId });
  for (const bad of ['', '!!', {}, encode({}), encode([{ $gt: '' }, attempt.attemptId]), encode([at, { $gt: '' }]),
    encode(['later', attempt.attemptId]), 'A'.repeat(201)]) assert.equal(decodeCursor(bad), null);
});
