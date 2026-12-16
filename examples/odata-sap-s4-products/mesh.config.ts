import { defineConfig } from '@graphql-mesh/compose-cli';
import { loadODataSubgraph } from '@omnigraph/odata';

/**
 * SAP S/4HANA-like OData V4 product service → Connectors.
 *
 * Point `SAP_ODATA_PRODUCT_ENDPOINT` at a real Gateway URL, or run the local
 * mock (`yarn mock` / docker compose) which listens on :8000.
 */
const productServiceRoot =
  process.env.SAP_ODATA_PRODUCT_ENDPOINT ||
  'http://127.0.0.1:8000/sap/opu/odata4/sap/api_product/srvd_a2x/sap/api_product/0001';

export const composeConfig = defineConfig({
  subgraphs: [
    {
      sourceHandler: loadODataSubgraph('ProductService', {
        endpoint: `${productServiceRoot.replace(/\/+$/, '')}/`,
        entityKeyFormat: 'parentheses',
        batch: 'multipart',
        expandNavProps: true,
      }),
    },
  ],
});
