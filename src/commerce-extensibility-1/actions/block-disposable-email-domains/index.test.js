import test from 'node:test';
import assert from 'node:assert/strict';
import { ok, successOperation, exceptionOperation } from '@adobe/aio-commerce-lib-webhooks/responses';
import { createHandler } from './index.js';

function setup(value = null, error = null) {
  let reads = 0;
  const handler = createHandler({
    configurationSchema: {},
    initializeConfig: async () => { if (error) throw error; },
    globalScope: () => ({ code: 'global' }),
    readConfig: async (key) => {
      assert.equal(key, 'blocked_email_domains');
      reads++;
      return { config: value === null ? null : { value } };
    },
  });
  return { handler, reads: () => reads };
}

const customer = (id, email) => ({ data: { customer: { data_model: { id, email } } } });

test('rejects a new account with blocked mixed-case domain and exact customer message', async () => {
  const { handler } = setup(' other.test, MAILINATOR.COM ');
  assert.deepEqual(await handler(customer(null, 'Alice@Mailinator.COM')),
    ok(exceptionOperation('Please use a permanent email address.')));
});

test('allows allowed domain and blocks default list when merchant has no override', async () => {
  const { handler } = setup();
  assert.deepEqual(await handler(customer(undefined, 'a@example.com')), ok(successOperation()));
  assert.deepEqual(await handler({ customer_id: '', customer_email: 'a@tempmail.com' }),
    ok(exceptionOperation('Please use a permanent email address.')));
});

test('existing customer bypasses config and is never blocked', async () => {
  const { handler, reads } = setup('mailinator.com');
  assert.deepEqual(await handler(customer(12, 'a@mailinator.com')), ok(successOperation()));
  assert.deepEqual(await handler({ customer_id: '12', customer_email: 'a@mailinator.com' }), ok(successOperation()));
  assert.equal(reads(), 0);
});

test('failed config read fails open and logs error type only', async () => {
  const { handler } = setup(null, new TypeError('private address private@example.com'));
  const lines = [];
  const previous = console.error;
  console.error = (line) => lines.push(line);
  try {
    assert.deepEqual(await handler(customer(null, 'private@example.com')), ok(successOperation()));
  } finally {
    console.error = previous;
  }
  assert.deepEqual(lines.map(JSON.parse), [{ operation: 'block_disposable_email_domains', errorType: 'TypeError' }]);
});
