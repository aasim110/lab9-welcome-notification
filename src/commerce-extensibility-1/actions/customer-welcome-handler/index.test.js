import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, main } from './index.js';
import schema from '../../../commerce-configuration-1/.generated/configuration-schema.json' with { type: 'json' };

const captureUrl = 'https://aisenseapi.com/services/v1/webhook_capture';
const customUrl = 'https://welcome.example.org/capture';
const event = (updated_at = '2026-10-08 17:00:00') => ({
  data: { value: { id: 123, email: 'person@example.com', created_at: '2026-10-08 17:00:00', updated_at } },
});
const response = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });

function setup(configValue, fetchImpl, stateOverrides = {}) {
  const calls = { init: 0, reads: 0, fetch: [], stateInit: 0, stateGet: [], statePut: [] };
  const values = new Map();
  const scope = { code: 'global', level: 'global' };
  const state = {
    get: async (key) => {
      calls.stateGet.push(key);
      if (stateOverrides.get) return stateOverrides.get(key);
      return values.has(key) ? { value: values.get(key) } : undefined;
    },
    put: async (key, value, options) => {
      calls.statePut.push({ key, value, options });
      if (stateOverrides.put) return stateOverrides.put(key, value, options);
      values.set(key, value);
      return key;
    },
  };
  const handler = createHandler({
    configurationSchema: schema,
    initializeState: async () => {
      calls.stateInit++;
      if (stateOverrides.init) return stateOverrides.init();
      return state;
    },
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
  return { handler, calls, values };
}

const successfulFetch = (baseUrl = captureUrl) => async (url, options) => {
  assert.equal(options.method, 'POST');
  assert.equal(options.redirect, 'error');
  if (url === baseUrl) {
    assert.equal(options.body, '');
    return response(200, { capture_id: 'abc123', update_url: `${baseUrl}/abc123` });
  }
  assert.equal(url, `${baseUrl}/abc123`);
  assert.deepEqual(JSON.parse(options.body), { email: 'person@example.com', created_at: '2026-10-08 17:00:00' });
  return response(200);
};

for (const [label, value, baseUrl] of [['unset', null, captureUrl], ['merchant-configured', customUrl, customUrl]]) {
  test(`${label} URL sends once, records dedup markers, and logs sent + skipped on redelivery`, async () => {
    const { handler, calls, values } = setup(value, successfulFetch(baseUrl));
    assert.deepEqual(await handler(event()), { statusCode: 200, body: { capture_id: 'abc123' } });
    assert.equal(calls.init, 1);
    assert.equal(calls.reads, 1);
    assert.deepEqual(calls.stateGet, ['welcomed-123', 'in-progress-123', 'welcome-log']);
    assert.deepEqual(calls.statePut.map(({ key, options }) => [key, options.ttl]), [
      ['in-progress-123', 60], ['welcomed-123', 2592000], ['welcome-log', 2592000],
    ]);
    assert.ok(JSON.parse(values.get('welcomed-123')).welcomedAt);
    assert.ok(JSON.parse(values.get('in-progress-123')).lockedAt);
    assert.deepEqual(JSON.parse(values.get('welcome-log'))[0], {
      entityId: 123, email: 'person@example.com', createdAt: '2026-10-08 17:00:00',
      sentAt: JSON.parse(values.get('welcome-log'))[0].sentAt, status: 'sent',
    });
    assert.ok(!Number.isNaN(Date.parse(JSON.parse(values.get('welcome-log'))[0].sentAt)));
    assert.deepEqual(calls.fetch.map(({ url }) => url), [baseUrl, `${baseUrl}/abc123`]);
    assert.deepEqual(await handler(event()), { statusCode: 200, body: { skipped: true, reason: 'already_welcomed' } });
    assert.deepEqual(JSON.parse(values.get('welcome-log')).map(({ status }) => status), ['skipped', 'sent']);
    assert.equal(calls.fetch.length, 2);
    assert.equal(calls.statePut.length, 4);
    assert.equal(calls.reads, 1);
  });
}

test('entity_id-only delivery and id-shaped redelivery share welcomed marker and log', async () => {
  const { handler, calls, values } = setup(null, successfulFetch());
  const alternate = event();
  delete alternate.data.value.id;
  alternate.data.value.entity_id = '123';
  assert.deepEqual(await handler(alternate), { statusCode: 200, body: { capture_id: 'abc123' } });
  assert.deepEqual(calls.stateGet, ['welcomed-123', 'in-progress-123', 'welcome-log']);
  assert.deepEqual(calls.statePut.map(({ key }) => key), ['in-progress-123', 'welcomed-123', 'welcome-log']);
  assert.deepEqual(await handler(event()), { statusCode: 200, body: { skipped: true, reason: 'already_welcomed' } });
  assert.equal(calls.fetch.length, 2);
  assert.equal(JSON.parse(values.get('welcome-log')).length, 2);
});

test('id takes precedence over entity_id when both are present', async () => {
  const { handler, calls } = setup(null, successfulFetch());
  const both = event();
  both.data.value.entity_id = '456';
  assert.deepEqual(await handler(both), { statusCode: 200, body: { capture_id: 'abc123' } });
  assert.deepEqual(calls.stateGet, ['welcomed-123', 'in-progress-123', 'welcome-log']);
});

test('in-progress delivery skips capture and logs skipped', async () => {
  const { handler, calls } = setup(null, async () => { throw new Error('unexpected request'); }, {
    get: async (key) => key === 'in-progress-123' ? { value: '{}' } : undefined,
  });
  assert.deepEqual(await handler(event()), { statusCode: 200, body: { skipped: true, reason: 'in_progress' } });
  assert.equal(calls.fetch.length, 0);
  assert.deepEqual(calls.statePut.map(({ key, value, options }) => [key, JSON.parse(value)[0].status, options.ttl]),
    [['welcome-log', 'skipped', 2592000]]);
  assert.equal(calls.init, 0);
});

test('profile update skips State, configuration lookup and outbound calls', async () => {
  const { handler, calls } = setup(null, async () => { throw new Error('unexpected request'); });
  assert.deepEqual(await handler(event('2026-10-09 09:00:00')),
    { statusCode: 200, body: { skipped: true, reason: 'update' } });
  assert.equal(calls.stateInit, 0);
  assert.equal(calls.init, 0);
  assert.equal(calls.fetch.length, 0);
  assert.deepEqual(await main(event('2026-10-09 09:00:00')),
    { statusCode: 200, body: { skipped: true, reason: 'update' } });
});

for (const failingPhase of ['capture', 'update']) {
  test(`transient ${failingPhase} failure retries three times, logs failed, without welcomed marker`, async () => {
    const { handler, calls, values } = setup(null, async (url) => {
      if (url === captureUrl && failingPhase === 'update') {
        return response(200, { capture_id: 'abc123', update_url: `${captureUrl}/abc123` });
      }
      return response(503);
    });
    assert.deepEqual(await handler(event()), { statusCode: 502, body: { error: 'welcome_notification_failed' } });
    assert.equal(calls.fetch.length, failingPhase === 'capture' ? 3 : 4);
    assert.equal(values.has('welcomed-123'), false);
    assert.deepEqual(calls.statePut.map(({ key }) => key), ['in-progress-123', 'welcome-log']);
    assert.equal(JSON.parse(values.get('welcome-log'))[0].status, 'failed');
  });
}

test('transient capture failure recovers on retry', async () => {
  let attempts = 0;
  const { handler, calls, values } = setup(null, async (url) => {
    if (url === captureUrl && ++attempts === 1) return response(502);
    return url === captureUrl
      ? response(200, { capture_id: 'abc123', update_url: `${captureUrl}/abc123` }) : response(200);
  });
  assert.deepEqual(await handler(event()), { statusCode: 200, body: { capture_id: 'abc123' } });
  assert.equal(calls.fetch.length, 3);
  assert.equal(JSON.parse(values.get('welcome-log'))[0].status, 'sent');
});

test('only malformed data.value returns 400 invalid_event without log or State access', async () => {
  const { handler, calls } = setup(null, async () => { throw new Error('unexpected request'); });
  for (const payload of [undefined, {}, { data: {} }, { data: { value: null } },
    { data: { value: 'text' } }, { data: { value: [] } }]) {
    assert.deepEqual(await handler(payload), { statusCode: 400, body: { error: 'invalid_event' } });
  }
  assert.equal(calls.stateInit, 0);
  assert.equal(calls.fetch.length, 0);
});

test('validation skips have precedence and log reason without PII, id, State keys or entries', async () => {
  const { handler, calls } = setup(null, async () => { throw new Error('unexpected request'); });
  const logs = [];
  const originalInfo = console.info;
  console.info = (line) => logs.push(line);
  try {
    const missingTimestamps = event('2026-10-09 09:00:00');
    delete missingTimestamps.data.value.created_at;
    delete missingTimestamps.data.value.id;
    missingTimestamps.data.value.email = 'private.invalid@example.com';
    const update = event('2026-10-09 09:00:00');
    delete update.data.value.id;
    update.data.value.email = 'invalid';
    const missingId = event();
    delete missingId.data.value.id;
    missingId.data.value.entity_id = 'unsafe:id';
    missingId.data.value.email = 'private.invalid@example.com';
    const missingEmail = event();
    delete missingEmail.data.value.email;
    for (const [payload, reason] of [
      [missingTimestamps, 'missing_timestamps'], [update, 'update'],
      [missingId, 'missing_customer_id'], [missingEmail, 'missing_email'],
      [{ data: { value: { ...event().data.value, email: 'invalid' } } }, 'missing_email'],
    ]) {
      assert.deepEqual(await handler(payload), { statusCode: 200, body: { skipped: true, reason } });
    }
  } finally { console.info = originalInfo; }
  assert.equal(calls.stateInit, 0);
  assert.equal(calls.init, 0);
  assert.equal(calls.fetch.length, 0);
  assert.equal(calls.statePut.length, 0);
  assert.deepEqual(logs.map((line) => JSON.parse(line)), [
    'missing_timestamps', 'update', 'missing_customer_id', 'missing_email', 'missing_email',
  ].map((reason) => ({ operation: 'customer_welcome', phase: 'validation', reason })));
  assert.ok(logs.every((line) => !line.includes('example.com') && !line.includes('123') &&
    !line.includes('welcomed-') && !line.includes('in-progress-')));
});

test('invalid id does not fall through to present entity_id', async () => {
  const { handler, calls } = setup(null, async () => { throw new Error('unexpected request'); });
  const invalid = event();
  invalid.data.value.id = 'a:b';
  invalid.data.value.entity_id = '123';
  assert.deepEqual(await handler(invalid), { statusCode: 200, body: { skipped: true, reason: 'missing_customer_id' } });
  assert.equal(calls.stateInit, 0);
});

test('invalid merchant URL fails without outbound requests', async () => {
  const { handler, calls } = setup('http://not-secure.example/capture', async () => { throw new Error('unexpected request'); });
  assert.deepEqual(await handler(event()), { statusCode: 500, body: { error: 'configuration_error' } });
  assert.equal(calls.fetch.length, 0);
});

test('configuration read failure does not silently use default', async () => {
  const handler = createHandler({
    configurationSchema: schema,
    initializeState: async () => ({ get: async () => undefined, put: async () => 'in-progress-123' }),
    initializeConfig: async () => {}, globalScope: () => ({}),
    readConfig: async () => { throw new Error('read failed'); },
    fetchImpl: async () => { throw new Error('unexpected request'); },
  });
  assert.deepEqual(await handler(event()), { statusCode: 500, body: { error: 'configuration_error' } });
});

test('rejects update URL outside configured host without sending customer data', async () => {
  const { handler, calls, values } = setup(customUrl, async () => response(200, {
    capture_id: 'abc123', update_url: 'https://other.example/capture',
  }));
  assert.deepEqual(await handler(event()), { statusCode: 502, body: { error: 'welcome_notification_failed' } });
  assert.equal(calls.fetch.length, 1);
  assert.equal(values.has('welcomed-123'), false);
  assert.equal(JSON.parse(values.get('welcome-log'))[0].status, 'failed');
});

for (const phase of ['init', 'get', 'put']) {
  test(`State ${phase} failure returns 500 and does not send`, async () => {
    const { handler, calls } = setup(null, async () => { throw new Error('unexpected request'); }, {
      [phase]: async () => { throw new Error('private state error details'); },
    });
    assert.deepEqual(await handler(event()), { statusCode: 500, body: { error: 'state_error' } });
    assert.equal(calls.fetch.length, 0);
    assert.equal(calls.init, 0);
  });
}

test('failure to write welcomed marker returns 500 without reporting success', async () => {
  const { handler, calls } = setup(null, successfulFetch(), {
    put: async (key) => { if (key === 'welcomed-123') throw new Error('private state error details'); return key; },
  });
  assert.deepEqual(await handler(event()), { statusCode: 500, body: { error: 'state_error' } });
  assert.equal(calls.fetch.length, 2);
  assert.equal(calls.statePut.length, 2);
});

test('welcome-log write failure does not alter a successful send', async () => {
  const { handler, calls } = setup(null, successfulFetch(), {
    put: async (key) => { if (key === 'welcome-log') throw new TypeError('private@example.com'); return key; },
  });
  assert.deepEqual(await handler(event()), { statusCode: 200, body: { capture_id: 'abc123' } });
  assert.deepEqual(calls.statePut.map(({ key }) => key), ['in-progress-123', 'welcomed-123', 'welcome-log']);
});

test('welcome-log read failure leaves duplicate-skip response unchanged', async () => {
  const { handler, calls } = setup(null, async () => { throw new Error('unexpected request'); }, {
    get: async (key) => {
      if (key === 'welcomed-123') return { value: '{}' };
      if (key === 'welcome-log') throw new TypeError('private@example.com');
      return undefined;
    },
  });
  assert.deepEqual(await handler(event()), { statusCode: 200, body: { skipped: true, reason: 'already_welcomed' } });
  assert.equal(calls.fetch.length, 0);
});

test('welcome-log prepends latest and keeps only fifty entries', async () => {
  const old = Array.from({ length: 50 }, (_, entityId) => ({ entityId }));
  let written;
  const { handler } = setup(null, async () => { throw new Error('unexpected request'); }, {
    get: async (key) => key === 'welcomed-123' ? { value: '{}' }
      : key === 'welcome-log' ? { value: JSON.stringify(old) } : undefined,
    put: async (key, value, options) => { written = { key, value: JSON.parse(value), options }; },
  });
  assert.deepEqual(await handler(event()), { statusCode: 200, body: { skipped: true, reason: 'already_welcomed' } });
  assert.equal(written.key, 'welcome-log');
  assert.equal(written.options.ttl, 2592000);
  assert.equal(written.value.length, 50);
  assert.equal(written.value[0].entityId, 123);
  assert.equal(written.value[49].entityId, 48);
});
