import { defineCustomInstallationStep } from '@adobe/aio-commerce-lib-app/management';
import { openDb } from '../src/commerce-extensibility-1/lib/db.js';
import { COLLECTION, INDEXES } from '../src/commerce-extensibility-1/lib/delivery-history.js';

/**
 * Creates the history indexes. Safe to repeat: identical index definitions are a no-op.
 * @param {{ collection: (name: string) => any }} client
 */
export async function createIndexes(client) {
  const collection = client.collection(COLLECTION);
  for (const { spec, options } of INDEXES) await collection.createIndex(spec, options);
}

export default defineCustomInstallationStep({
  install: async (_config, context) => {
    const client = await openDb(context.params);
    try {
      await createIndexes(client);
      return { collection: COLLECTION, indexes: INDEXES.map(({ options }) => options.name) };
    } finally {
      await client.close();
    }
  },
  // Delivery history is evidence: uninstalling the app deliberately leaves it in place.
  uninstall: async () => {},
});
