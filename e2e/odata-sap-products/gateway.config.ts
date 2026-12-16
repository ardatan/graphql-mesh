import { defineConfig } from '@graphql-hive/gateway';
import { useSapODataCsrf } from './plugins/useSapODataCsrf.js';

/**
 * CSRF for mutating OData / `$batch` against mock-sap (Hive Gateway onFetch).
 * Endpoint is derived from each mutating request URL (strips `/$batch`).
 */
export const gatewayConfig = defineConfig({
  maskedErrors: false,
  plugins: () => [useSapODataCsrf()],
});
