import test from 'node:test';
import assert from 'node:assert/strict';
import { createHandler, main } from './index.js';
import { LEASE_MS } from '../../lib/delivery-history.js';
import schema from '../../../commerce-configuration-1/.generated/configuration-schema.json' with { type: 'json' };
import { createFakeDb, dbError } from '../../../../test/fake-db.js';

const SECRET = 'unit-test-only-not-a-real-secret-value';
const BASE = 'https://aisenseapi.com/services/v1/webhook_capture';
const CREATED = '2026-10-08 17:00:00';
const event = (overrides = {}) => ({
  CUSTOMER_KEY_SECRET: SECRET,
  data: { value: { id: 123, email: 'person@example.com', created_at: CREATED, updated_at: CREATED, ...overrides } },
});
const response = (status, data) => ({ ok: status >= 200 && status < 300, status, json: async () => data });
const accept = (base = BASE) => async (url) => url === base
  ? response(200, { capture_id: 'abc123', update_url: `${base}/abc123` }) : response(200);
const named = (name) => Object.assign(new Error('person@example.com token-xyz'), { name });

function setup({ config = null, fetchImpl = accept(config ?? BASE), state: overrides = {}, readConfig, db = createFakeDb() } = {}) {
  const values = new Map();
  const puts = [];
  const sent = [];
  const clock = { ms: Date.parse('2026-10-08T17:00:05Z') };
  const state = {
    get: async (key) => { overrides.get?.(key); return values.has(key) ? { value: values.get(key) } : undefined; },
    put: async (key, value, options) => {
      overrides.put?.(key, JSON.parse(value));
      puts.push({ key, value: JSON.parse(value), ttl: options.ttl });
      values.set(key, value);
    },
  };
  const handler = createHandler({
    configurationSchema: schema,
    initializeConfig: async ({ schema: received }) => assert.equal(received, schema),
    globalScope: (code, level) => ({ code, level }),
    readConfig: readConfig ?? (async (key) => {
      assert.equal(key, 'webhook_capture_base_url');
      return { config: config === null ? null : { value: config } };
    }),
    initializeState: async () => { overrides.init?.(); return state; },
    fetchImpl: async (url, options) => { sent.push({ url, options }); return fetchImpl(url, options); },
    connectDb: db.connect,
    now: () => new Date(clock.ms),
  });
  return { handler, values, puts, sent, db, clock };
}

/** Captures every console line, so each scenario can be checked for leaked data. */
async function captureLogs(run) {
  const lines = [];
  const original = { info: console.info, warn: console.warn, error: console.error, log: console.log };
  for (const level of Object.keys(original)) console[level] = (...args) => lines.push(args.join(' '));
  try { await run(); } finally { Object.assign(console, original); }
  return lines;
}

for (const [label, config] of [['default', null], ['merchant-configured', 'https://welcome.example.org/capture']]) {
  test(`${label} URL: a new customer is sent once; State and history agree; redelivery is skipped`, async () => {
    const { handler, puts, sent, db, values } = setup({ config });
    assert.deepEqual(await handler(event()), { statusCode: 200, body: { capture_id: 'abc123' } });
    assert.deepEqual(sent.map(({ url }) => url), [config ?? BASE, `${config ?? BASE}/abc123`]);
    assert.ok(sent.every(({ options }) => options.redirect === 'error' && options.method === 'POST'));
    assert.deepEqual(JSON.parse(sent[1].options.body), { email: 'person@example.com', created_at: CREATED });
    assert.deepEqual(puts.map(({ value, ttl }) => [value.status, ttl]), [['received', 180], ['delivered', 2592000]]);

    assert.deepEqual(await handler(event()), { statusCode: 200, body: { skipped: true, reason: 'already_welcomed' } });
    assert.equal(sent.length, 2);
    assert.equal(values.size, 1);
    assert.equal(db.docs.length, 1);
    const [stateKey, stateValue] = [...values][0];
    const { attempt_id, customer_key, ...rest } = db.docs[0];
    assert.equal(stateKey, `delivery-${attempt_id}`);
    assert.match(customer_key, /^[a-f0-9]{64}$/);
    assert.deepEqual(rest, { event_at: '2026-10-08T17:00:00.000Z', status: 'delivered', capture_id: 'abc123',
      received_at: '2026-10-08T17:00:05.000Z', completed_at: '2026-10-08T17:00:05.000Z', error_category: null });
    assert.deepEqual(JSON.parse(stateValue),
      { status: 'delivered', capture_id: 'abc123', completed_at: rest.completed_at });
    assert.equal(db.stats.connected, db.stats.closed);
  });
}

test('id-shaped and entity_id-shaped events resolve to the same attempt; id wins when both exist', async () => {
  const { handler, sent, db } = setup();
  await handler(event({ id: undefined, entity_id: '123' }));
  assert.equal((await handler(event({ id: 123, entity_id: '456' }))).body.reason, 'already_welcomed');
  assert.equal(sent.length, 2);
  assert.equal(db.docs.length, 1);
  await handler(event({ id: 456 }));
  assert.equal(db.docs.length, 2);
  assert.notEqual(db.docs[0].customer_key, db.docs[1].customer_key);
});

test('concurrent deliveries of one event send once', async () => {
  const { handler, sent, db } = setup();
  const results = await Promise.all([handler(event()), handler(event()), handler(event())]);
  assert.equal(sent.length, 2);
  assert.equal(db.docs.length, 1);
  assert.equal(results.filter(({ body }) => body.capture_id).length, 1);
  assert.equal(results.filter(({ body }) => body.reason === 'in_progress').length, 2);
});

test('profile updates skip State, database and outbound calls, including through the real export', async () => {
  const { handler, sent, puts, db } = setup();
  const update = event({ updated_at: '2026-10-09 09:00:00' });
  assert.deepEqual(await handler(update), { statusCode: 200, body: { skipped: true, reason: 'update' } });
  assert.deepEqual(await main(update), { statusCode: 200, body: { skipped: true, reason: 'update' } });
  assert.deepEqual([sent.length, puts.length, db.stats.connected], [0, 0, 0]);
});

test('malformed events are rejected and invalid fields skipped before any storage or send', async () => {
  const { handler, sent, puts, db } = setup();
  for (const payload of [undefined, {}, { data: {} }, { data: { value: null } }, { data: { value: 'x' } }, { data: { value: [] } }]) {
    assert.deepEqual(await handler(payload), { statusCode: 400, body: { error: 'invalid_event' } });
  }
  for (const [overrides, reason] of [
    [{ created_at: undefined }, 'missing_timestamps'], [{ created_at: 'soon', updated_at: 'soon' }, 'missing_timestamps'],
    [{ id: undefined }, 'missing_customer_id'], [{ id: { $ne: null } }, 'missing_customer_id'],
    [{ id: 'a:b', entity_id: '123' }, 'missing_customer_id'], [{ id: 0 }, 'missing_customer_id'],
    [{ email: undefined }, 'missing_email'], [{ email: 'invalid' }, 'missing_email'],
  ]) assert.deepEqual(await handler(event(overrides)), { statusCode: 200, body: { skipped: true, reason } });
  assert.deepEqual([sent.length, puts.length, db.stats.connected], [0, 0, 0]);
});

test('a cleared webhook URL disables sending without an error or a stored attempt', async () => {
  const { handler, sent, db } = setup({ config: '  ' });
  assert.deepEqual(await handler(event()), { statusCode: 200, body: { skipped: true, reason: 'webhook_disabled' } });
  assert.deepEqual([sent.length, db.docs.length], [0, 0]);
});

test('invalid or unreadable configuration and a missing key secret fail explicitly', async () => {
  const cases = [
    [setup({ config: 'http://not-secure.example/capture' }), event()],
    [setup({ readConfig: async () => { throw new Error('read failed'); } }), event()],
    [setup(), { ...event(), CUSTOMER_KEY_SECRET: undefined }],
    [setup(), { ...event(), CUSTOMER_KEY_SECRET: '$CUSTOMER_KEY_SECRET' }],
  ];
  for (const [{ handler, sent, db }, payload] of cases) {
    assert.deepEqual(await handler(payload), { statusCode: 500, body: { error: 'configuration_error' } });
    assert.deepEqual([sent.length, db.docs.length], [0, 0]);
  }
});

for (const [label, fetchImpl, category, calls] of [
  ['timeout', async () => { throw named('TimeoutError'); }, 'timeout', 3],
  ['network failure', async () => { throw named('TypeError'); }, 'upstream_unavailable', 3],
  ['503', async () => response(503), 'upstream_unavailable', 3],
  ['rejection', async () => response(422), 'upstream_rejected', 1],
  ['503 on the second call', async (url) => url === BASE ? accept()(url) : response(503), 'upstream_unavailable', 4],
  ['foreign update URL', async () => response(200, { capture_id: 'abc123', update_url: 'https://other.example/x' }), 'invalid_upstream_response', 1],
  ['oversized capture ID', async () => response(200, { capture_id: 'x'.repeat(200), update_url: `${BASE}/x` }), 'invalid_upstream_response', 1],
]) {
  test(`upstream ${label} is recorded as failed/${category} and a redelivery may retry`, async () => {
    let broken = true;
    const { handler, values, sent, db } = setup({ fetchImpl: (url) => broken ? fetchImpl(url) : accept()(url) });
    assert.deepEqual(await handler(event()), { statusCode: 502, body: { error: 'welcome_notification_failed' } });
    assert.equal(sent.length, calls);
    assert.deepEqual([db.docs[0].status, db.docs[0].error_category], ['failed', category]);
    assert.deepEqual(JSON.parse([...values.values()][0]), { status: 'failed', error_category: category });
    broken = false;
    assert.equal((await handler(event())).body.capture_id, 'abc123');
    assert.equal(db.docs.length, 1);
    assert.deepEqual([db.docs[0].status, db.docs[0].error_category], ['delivered', null]);
  });
}

test('a transient failure recovers within one delivery', async () => {
  let first = true;
  const { handler, sent } = setup({ fetchImpl: async (url) => {
    if (first) { first = false; return response(502); }
    return accept()(url);
  } });
  assert.equal((await handler(event())).body.capture_id, 'abc123');
  assert.equal(sent.length, 3);
});

for (const phase of ['connect', 'findOneAndUpdate']) {
  test(`database ${phase} failure before sending returns an error and sends nothing`, async () => {
    const { handler, sent, db } = setup();
    db.fail.set(phase, dbError('person@example.com'));
    assert.deepEqual(await handler(event()), { statusCode: 500, body: { error: 'history_error' } });
    assert.equal(sent.length, 0);
    db.fail.clear();
    assert.equal((await handler(event())).body.capture_id, 'abc123');
  });
}

test('database failure after sending is reported, then repaired by redelivery without a second send', async () => {
  const { handler, sent, db } = setup();
  db.fail.set('updateOne', dbError('down'));
  assert.deepEqual(await handler(event()), { statusCode: 500, body: { error: 'history_error' } });
  assert.equal(db.docs[0].status, 'received');
  db.fail.clear();
  assert.equal((await handler(event())).body.reason, 'already_welcomed');
  assert.deepEqual([db.docs[0].status, db.docs[0].capture_id, sent.length], ['delivered', 'abc123', 2]);
});

test('State init and read failures return an error before sending', async () => {
  for (const phase of ['init', 'get']) {
    const { handler, sent } = setup({ state: { [phase]: () => { throw new Error('private'); } } });
    assert.deepEqual(await handler(event()), { statusCode: 500, body: { error: 'state_error' } });
    assert.equal(sent.length, 0);
  }
});

test('State write failure before sending releases the claim so a retry can send', async () => {
  let broken = true;
  const { handler, sent, db } = setup({ state: { put: () => { if (broken) throw new Error('private'); } } });
  assert.deepEqual(await handler(event()), { statusCode: 500, body: { error: 'state_error' } });
  assert.deepEqual([sent.length, db.docs[0].error_category], [0, 'state_unavailable']);
  broken = false;
  assert.equal((await handler(event())).body.capture_id, 'abc123');
});

test('State write failure after sending, or State expiry, is healed from history without a second send', async () => {
  let broken = true;
  const { handler, sent, values } = setup({ state: {
    put: (key, value) => { if (broken && value.status === 'delivered') throw new Error('private'); },
  } });
  assert.deepEqual(await handler(event()), { statusCode: 500, body: { error: 'state_error' } });
  broken = false;
  values.clear();
  assert.equal((await handler(event())).body.reason, 'already_welcomed');
  assert.equal(sent.length, 2);
  assert.equal(JSON.parse([...values.values()][0]).status, 'delivered');
});

test('an abandoned claim is only taken over after its lease expires', async () => {
  const { handler, sent, db, clock, values } = setup();
  await handler(event());
  Object.assign(db.docs[0], { status: 'received', completed_at: null, capture_id: null });
  values.clear();
  clock.ms += LEASE_MS;
  assert.equal((await handler(event())).body.reason, 'in_progress');
  clock.ms += 1;
  assert.equal((await handler(event())).body.capture_id, 'abc123');
  assert.equal(sent.length, 4);
});

test('privacy: no name, email, token, raw ID or upstream text in logs, State, history or responses', async () => {
  const outputs = [];
  const logs = await captureLogs(async () => {
    const scenarios = [
      setup(), setup({ config: '' }), setup({ config: 'http://x' }),
      setup({ fetchImpl: async () => { throw named('TypeError'); } }),
      setup({ fetchImpl: async () => response(422, { message: 'person@example.com token-xyz' }) }),
      setup({ state: { get: () => { throw named('Error'); } } }),
    ];
    const broken = setup();
    broken.db.fail.set('findOneAndUpdate', dbError('person@example.com token-xyz'));
    for (const { handler, values, db } of [...scenarios, broken]) {
      const payload = event({ id: 987654321, firstname: 'Personname' });
      outputs.push(await handler(payload), await handler(payload), [...values], db.docs);
    }
  });
  assert.ok(logs.length > 0);
  for (const text of [...logs, JSON.stringify(outputs)]) {
    assert.doesNotMatch(text, /person@example|Personname|token-xyz|987654321|unit-test-only/);
  }
});
