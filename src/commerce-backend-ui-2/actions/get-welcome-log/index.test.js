import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler } from './index.js';

const entry = (id, email = 'alice@domain.com') => ({
  entityId: id, email, createdAt: '2026-10-08 17:00:00',
  sentAt: '2026-10-08T17:00:02.000Z', status: 'sent',
});
const reader = (value) => createHandler({ initializeState: async () => ({
  get: async (key) => {
    assert.equal(key, 'welcome-log');
    return value === undefined ? undefined : { value: JSON.stringify(value) };
  },
}) });

test('masks raw email and returns only approved fields', async () => {
  const result = await reader([entry(123)])();
  assert.equal(result.statusCode, 200);
  assert.deepEqual(result.body.entries, [{ entityId: 123, createdAt: '2026-10-08 17:00:00',
    sentAt: '2026-10-08T17:00:02.000Z', status: 'sent', maskedEmail: 'a***@domain.com' }]);
  assert.ok(!JSON.stringify(result).includes('alice@domain.com'));
  assert.equal(result.headers['cache-control'], 'no-store');
});

test('empty State returns empty list and oversized State is capped at fifty', async () => {
  assert.deepEqual((await reader(undefined)()).body.entries, []);
  const entries = (await reader(Array.from({ length: 55 }, (_, index) => entry(index + 1)))()).body.entries;
  assert.equal(entries.length, 50);
  assert.equal(entries[49].entityId, 50);
});

test('State failure does not expose stored email or error details', async () => {
  const handler = createHandler({ initializeState: async () => { throw new Error('alice@domain.com'); } });
  const result = await handler();
  assert.equal(result.statusCode, 500);
  assert.deepEqual(result.body, { error: 'welcome_log_unavailable' });
  assert.ok(!JSON.stringify(result).includes('alice@domain.com'));
});
