import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { load } from 'js-yaml';
import { DB_REGION } from '../src/commerce-extensibility-1/lib/db.js';
import { createIndexes } from '../scripts/setup-database.js';
import { createFakeDb, dbError } from './fake-db.js';

const yaml = (path) => load(readFileSync(new URL(`../${path}`, import.meta.url), 'utf8'));

test('the manifest and the code use the same database region, with auto-provisioning on', () => {
  assert.deepEqual(yaml('app.config.yaml').application.runtimeManifest.database,
    { 'auto-provision': true, region: DB_REGION });
});

test('every database action gets IMS credentials, and the history action is protected', () => {
  const events = yaml('src/commerce-extensibility-1/ext.config.yaml').runtimeManifest.packages;
  const admin = yaml('src/commerce-backend-ui-2/ext.config.yaml').runtimeManifest.packages;
  const history = admin['customer-welcome'].actions['get-delivery-history'];
  for (const action of [events['app-management'].actions.installation,
    events['customer-welcome'].actions['customer-welcome-handler'], history]) {
    assert.equal(action.annotations['include-ims-credentials'], true);
  }
  assert.equal(history.annotations['require-adobe-auth'], true);
  assert.equal(history.annotations.final, true);
  assert.equal(events['customer-welcome'].actions['customer-welcome-handler'].web, 'no');
});

test('installation creates the unique attempt index and the customer/newest-first index', async () => {
  const db = createFakeDb();
  await createIndexes(await db.connect());
  assert.deepEqual(db.stats.indexes.map(({ spec, options }) => [spec, options.unique ?? false]), [
    [{ attempt_id: 1 }, true], [{ customer_key: 1, event_at: -1, attempt_id: -1 }, false],
  ]);
  db.fail.set('createIndex', dbError('down'));
  await assert.rejects(createIndexes(await db.connect()));
});
