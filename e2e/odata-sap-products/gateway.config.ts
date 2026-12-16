import { defineConfig } from '@graphql-hive/gateway';
import { useSapODataCsrf } from '@graphql-mesh/plugin-sap-odata-csrf';

/**
 * CSRF for mutating OData / `$batch` against mock-sap via the Mesh/Gateway
 * `@graphql-mesh/plugin-sap-odata-csrf` package (not transport-connect).
 */
export const gatewayConfig = defineConfig({
  maskedErrors: false,
  plugins: () => [useSapODataCsrf()],
});
