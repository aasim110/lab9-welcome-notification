import { ok, successOperation, exceptionOperation } from '@adobe/aio-commerce-lib-webhooks/responses';
import { initialize, getConfigurationByKey, byCodeAndLevel } from '@adobe/aio-commerce-lib-config';
import schema from '../../../commerce-configuration-1/.generated/configuration-schema.json' with { type: 'json' };

const DEFAULT_DOMAINS = 'mailinator.com,tempmail.com,10minutemail.com';
const ALLOW = () => ok(successOperation());

export function createHandler({ initializeConfig, readConfig, globalScope, configurationSchema }) {
  return async function blockDisposableEmailDomains(params) {
    try {
      // Named field mappings are flattened by Commerce. Also accept the original nested shape.
      const customer = params?.data?.customer?.data_model ?? params?.customer?.data_model;
      const id = params?.customer_id ?? customer?.id;
      if (id !== null && id !== undefined && id !== '') return ALLOW();

      const email = params?.customer_email ?? customer?.email;
      if (typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return ALLOW();
      await initializeConfig({ schema: configurationSchema });
      const { config } = await readConfig('blocked_email_domains', globalScope('global', 'global'));
      const raw = config?.value ?? DEFAULT_DOMAINS;
      if (typeof raw !== 'string') throw new TypeError('Invalid configuration');
      const blocked = new Set(raw.split(',').map((domain) => domain.trim().toLowerCase()).filter(Boolean));
      const domain = email.slice(email.lastIndexOf('@') + 1).toLowerCase();
      return blocked.has(domain) ? ok(exceptionOperation('Please use a permanent email address.')) : ALLOW();
    } catch (error) {
      console.error(JSON.stringify({ operation: 'block_disposable_email_domains',
        errorType: error instanceof Error ? error.name : 'UnknownError' }));
      return ALLOW();
    }
  };
}

export const main = createHandler({
  initializeConfig: initialize,
  readConfig: getConfigurationByKey,
  globalScope: byCodeAndLevel,
  configurationSchema: schema,
});
