import { defineConfig } from '@graphql-hive/gateway';
import { useSapODataCsrf } from './useSapODataCsrf.js';

/**
 * Inline SAP Gateway CSRF `onFetch` pattern (copy-paste from docs Examples).
 * Not a published plugin package; transport-connect stays CSRF-free.
 */
export const gatewayConfig = defineConfig({
  maskedErrors: false,
  plugins: () => [useSapODataCsrf()],
});
