import { Opts } from '@e2e/opts';
import { defineConfig, loadGraphQLHTTPSubgraph } from '@graphql-mesh/compose-cli';

const opts = Opts(process.argv);

/**
 * Single accounts subgraph is enough for Query.users rate-limit scenarios
 * (same field the Gateway federation-rate-limiting suite hits).
 */
export const composeConfig = defineConfig({
  subgraphs: [
    {
      sourceHandler: loadGraphQLHTTPSubgraph('accounts', {
        endpoint: `http://localhost:${opts.getServicePort('accounts')}/graphql`,
      }),
    },
  ],
});
