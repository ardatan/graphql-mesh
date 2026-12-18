import { defineConfig } from '@graphql-hive/gateway';
import { useAssertMultipartBatchHttpTerminator } from './assertMultipartBatchHttpTerminator.js';
import { useSapODataCsrf } from './useSapODataCsrf.js';

/**
 * Inline SAP Gateway CSRF `onFetch` pattern (copy-paste from docs Examples).
 * Not a published plugin package; transport-connect stays CSRF-free.
 *
 * `useAssertMultipartBatchHttpTerminator` rejects bodiless GET `$batch` parts that
 * lose their HTTP header blank line after RFC 2046 MIME framing (real SAP 400 mode;
 * mock-sap alone is too lenient to catch it).
 */
export const gatewayConfig = defineConfig({
  maskedErrors: false,
  plugins: () => [useSapODataCsrf(), useAssertMultipartBatchHttpTerminator()],
});
