import { Opts } from '@e2e/opts';
import { defineConfig as defineGatewayConfig } from '@graphql-hive/gateway';
import {
  defineConfig as defineComposeConfig,
  loadGraphQLHTTPSubgraph,
} from '@graphql-mesh/compose-cli';

const opts = Opts(process.argv);

/** Mesh Compose path for the accounts + transactions cross-subgraph @fromContext graph. */
export const composeConfig = defineComposeConfig({
  subgraphs: [
    {
      sourceHandler: loadGraphQLHTTPSubgraph('accounts', {
        endpoint: `http://localhost:${opts.getServicePort('accounts')}/graphql`,
      }),
    },
    {
      sourceHandler: loadGraphQLHTTPSubgraph('transactions', {
        endpoint: `http://localhost:${opts.getServicePort('transactions')}/graphql`,
      }),
    },
  ],
});

export const gatewayConfig = defineGatewayConfig({});
