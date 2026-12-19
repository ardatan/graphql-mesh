import { Opts } from '@e2e/opts';
import { defineConfig } from '@graphql-mesh/compose-cli';
import { loadODataSubgraph } from '@omnigraph/odata';

const opts = Opts(process.argv);

const productServiceRoot = `http://127.0.0.1:${opts.getServicePort('mock-sap')}/sap/opu/odata4/sap/api_product/srvd_a2x/sap/api_product/0001`;

/**
 * SAP S/4HANA-like OData V4 product service (mock-sap) → Connectors.
 * `$metadata` is fetched live from `{endpoint}/$metadata` (no pinned fixture).
 * CSRF is `@graphql-mesh/plugin-sap-odata-csrf` on Hive Gateway (see gateway.config.ts).
 */
export const composeConfig = defineConfig({
  subgraphs: [
    {
      sourceHandler: loadODataSubgraph('ProductService', {
        endpoint: `${productServiceRoot}/`,
        // No `source:` — compose pulls $metadata from the running mock-sap container.
        entityKeyFormat: 'parentheses',
        batch: 'multipart',
        expandNavProps: true,
      }),
    },
  ],
});
