import { Opts } from '@e2e/opts';
import { defineConfig as defineGatewayConfig } from '@graphql-hive/gateway';
import { defineConfig as defineComposeConfig } from '@graphql-mesh/compose-cli';
import { loadJSONSchemaSubgraph } from '@omnigraph/json-schema';

const opts = Opts(process.argv);

/**
 * Faithful #10198 repro: JSON Schema Shop subgraph with numeric Terms enum,
 * Customer / CustomerOrError oneOf, and format: date on input.
 */
export const composeConfig = defineComposeConfig({
  cwd: import.meta.dirname,
  subgraphs: [
    {
      sourceHandler: loadJSONSchemaSubgraph('Shop', {
        endpoint: `http://localhost:${opts.getServicePort('shop')}`,
        operations: [
          {
            type: 'Query',
            field: 'customer',
            path: '/customers/{args.id}',
            method: 'GET',
            argTypeMap: { id: { type: 'string' } },
            responseSchema: './schema.json#/$defs/Customer',
          },
          {
            type: 'Mutation',
            field: 'addCustomer',
            path: '/customers',
            method: 'POST',
            requestSchema: './schema.json#/$defs/CustomerInput',
            responseSchema: './schema.json#/$defs/CustomerOrError',
          },
        ],
      }),
    },
  ],
});

export const gatewayConfig = defineGatewayConfig({});
