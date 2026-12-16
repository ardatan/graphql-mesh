import { Opts } from '@e2e/opts';
import { defineConfig } from '@graphql-mesh/compose-cli';
import { loadODataSubgraph } from '@omnigraph/odata';

const opts = Opts(process.argv);

const productServiceRoot = `http://127.0.0.1:${opts.getServicePort('mock-sap')}/sap/opu/odata4/sap/api_product/srvd_a2x/sap/api_product/0001`;

/**
 * SAP S/4HANA-like OData V4 product service (mock-sap) → Connectors.
 * Parentheses entity keys + multipart `$batch`. CSRF is a Hive Gateway onFetch
 * plugin (see gateway.config.ts / examples/odata-sap-s4-csrf).
 */
export const composeConfig = defineConfig({
  subgraphs: [
    {
      sourceHandler: loadODataSubgraph('ProductService', {
        endpoint: `${productServiceRoot}/`,
        entityKeyFormat: 'parentheses',
        batch: 'multipart',
        expandNavProps: true,
      }),
    },
  ],
});
