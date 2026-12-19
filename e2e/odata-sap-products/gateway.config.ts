import { defineConfig } from '@graphql-hive/gateway';
import { useSapODataCsrf } from '@graphql-mesh/plugin-sap-odata-csrf';
import { useAssertMultipartBatchHttpTerminator } from './assertMultipartBatchHttpTerminator.js';

/**
 * SAP Gateway CSRF via `@graphql-mesh/plugin-sap-odata-csrf`.
 * Transport-connect stays CSRF-free. Scope one plugin instance to one SAP
 * service root and one credential context.
 *
 * `useAssertMultipartBatchHttpTerminator` rejects bodiless GET `$batch` parts that
 * lose their HTTP header blank line after RFC 2046 MIME framing (real SAP 400 mode;
 * mock-sap alone is too lenient to catch it).
 */
export const gatewayConfig = defineConfig({
  maskedErrors: false,
  plugins: () => [useSapODataCsrf(), useAssertMultipartBatchHttpTerminator()],
});
