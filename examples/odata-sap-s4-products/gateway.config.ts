import { defineConfig } from '@graphql-hive/gateway';
import { useSapODataCsrf } from './useSapODataCsrf.js';

/**
 * CSRF for mutating OData / `$batch` (Hive Gateway `onFetch`).
 * Endpoint is derived from each mutating request URL (strips `/$batch`).
 */
export const gatewayConfig = defineConfig({
  plugins: () => [useSapODataCsrf()],
});
