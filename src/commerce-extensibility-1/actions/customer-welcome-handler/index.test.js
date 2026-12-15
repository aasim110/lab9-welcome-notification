import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, main } from './index.js';
import schema from '../../../commerce-configuration-1/.generated/configuration-schema.json' with { type: 'json' };

const captureUrl = 'https://aisenseapi.com/services/v1/webhook_capture';
const customUrl = 'https://welcome.example.org/capture';
const event = (updated_at = '2026-10-08 17:00:00') => ({
  data: { value: { email: 'person@example.com', created_at: '2026-10-08 17:00:00', updated_at } },
});
const response = (status, data) => ({
  ok: status >= 200 && status < 300, status, json: async () => data,
});

function setup(configValue, fetchImpl) {
  const calls = { init: 0, reads: 0, fetch: [] };
  const scope = { code: 'global', level: 'global' };
  const handler = createHandler({
    configurationSchema: schema,
    initializeConfig: async ({ schema: received }) => {
      calls.init++;
      assert.equal(received, schema);
    },
    globalScope: (code, level) => {
      assert.equal(code, 'global');
      assert.equal(level, 'global');
      return scope;
    },
    readConfig: async (key, selector) => {
      calls.reads++;
      assert.equal(key, 'webhook_capture_base_url');
      assert.equal(selector, scope);
      return { config: configValue === null ? null : { value: configValue } };
    },
    fetchImpl: async (url, options) => {
      calls.fetch.push({ url, options });
      return fetchImpl(url, options);
    },
  });
  return { handler, calls };
}

for (const [label, value, baseUrl] of [
  ['unset', null, captureUrl],
  ['merchant-configured', customUrl, customUrl],
]) {
  test(`${label} URL: new account POSTs twice and returns capture_id`, async () => {
    const updateUrl = `${baseUrl}/abc123`;
    const { handler, calls } = setup(value, async (url, options) => {
      assert.equal(options.method, 'POST');
      assert.equal(options.redirect, 'error');
      if (url === baseUrl) {
        assert.equal(options.body, '');
        return response(200, { capture_id: 'abc123', update_url: updateUrl });
      }
      assert.equal(url, updateUrl);
      assert.deepEqual(JSON.parse(options.body), {
        email: 'person@example.com', created_at: '2026-10-08 17:00:00',
      });
      return response(200);
    });
    assert.deepEqual(await handler(event()), { statusCode: 200, body: { capture_id: 'abc123' } });
    assert.equal(calls.init, 1);
    assert.equal(calls.reads, 1);
    assert.deepEqual(calls.fetch.map(({ url }) => url), [baseUrl, updateUrl]);
  });
}

test('profile update skips configuration lookup and outbound calls', async () => {
  const { handler, calls } = setup(null, async () => { throw new Error('unexpected request'); });
  assert.deepEqual(await handler(event('2026-10-09 09:00:00')), {
    statusCode: 200, body: { skipped: true, reason: 'update' },
  });
  assert.equal(calls.init, 0);
  assert.equal(calls.reads, 0);
  assert.equal(calls.fetch.length, 0);
  // Runtime entrypoint also skips before accessing live configuration.
  assert.deepEqual(await main(event('2026-10-09 09:00:00')), {
    statusCode: 200, body: { skipped: true, reason: 'update' },
  });
});

for (const failingPhase of ['capture', 'update']) {
  test(`transient ${failingPhase} failure retries three times then returns 502`, async () => {
    const { handler, calls } = setup(null, async (url) => {
      if (url === captureUrl && failingPhase === 'update') {
        return response(200, { capture_id: 'abc123', update_url: `${captureUrl}/abc123` });
      }
      return response(503);
    });
    assert.deepEqual(await handler(event()), {
      statusCode: 502, body: { error: 'welcome_notification_failed' },
    });
    assert.equal(calls.fetch.length, failingPhase === 'capture' ? 3 : 4);
  });
}

test('transient capture failure recovers on retry', async () => {
  let attempts = 0;
  const { handler, calls } = setup(null, async (url) => {
    if (url === captureUrl && ++attempts === 1) return response(502);
    return url === captureUrl
      ? response(200, { capture_id: 'abc123', update_url: `${captureUrl}/abc123` })
      : response(200);
  });
  assert.deepEqual(await handler(event()), { statusCode: 200, body: { capture_id: 'abc123' } });
  assert.equal(calls.fetch.length, 3);
});

test('invalid event and invalid merchant URL fail without outbound requests', async () => {
  const { handler, calls } = setup('http://not-secure.example/capture', async () => {
    throw new Error('unexpected request');
  });
  assert.deepEqual(await handler({ data: { value: { email: 'person@example.com' } } }), {
    statusCode: 400, body: { error: 'invalid_event' },
  });
  assert.deepEqual(await handler(event()), {
    statusCode: 500, body: { error: 'configuration_error' },
  });
  assert.equal(calls.fetch.length, 0);
});

test('configuration read failure does not silently use the default', async () => {
  const handler = createHandler({
    configurationSchema: schema,
    initializeConfig: async () => {},
    globalScope: () => ({}),
    readConfig: async () => { throw new Error('read failed'); },
    fetchImpl: async () => { throw new Error('unexpected request'); },
  });
  assert.deepEqual(await handler(event()), { statusCode: 500, body: { error: 'configuration_error' } });
});

test('rejects update URL outside the configured host without sending customer data', async () => {
  const { handler, calls } = setup(customUrl, async () => response(200, {
    capture_id: 'abc123', update_url: 'https://other.example/capture',
  }));
  assert.deepEqual(await handler(event()), {
    statusCode: 502, body: { error: 'welcome_notification_failed' },
  });
  assert.equal(calls.fetch.length, 1);
});
