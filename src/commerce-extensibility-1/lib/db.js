import { getImsAuthProvider, resolveImsAuthParams } from '@adobe/aio-commerce-lib-auth';
import { init as initDb } from '@adobe/aio-lib-db';

/** Must equal application.runtimeManifest.database.region in app.config.yaml (enforced by a test). */
export const DB_REGION = 'amer';

/**
 * Opens a client with the credentials injected by include-ims-credentials. The caller must close it.
 * @param {Record<string, unknown>} params
 */
export async function openDb(params) {
  const token = await getImsAuthProvider(resolveImsAuthParams(params)).getAccessToken();
  const db = await initDb({ token, region: DB_REGION });
  return db.connect();
}
