import { parse, type GraphQLSchema } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import { composeLocalSchemasWithApollo } from './helpers';

describe('Aliased __typename', () => {
  const readings = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Query {
          reading: Reading
        }

        type Reading {
          site: Site!
        }

        type Site @key(fields: "id") {
          id: ID!
        }
      `),
      resolvers: {
        Query: {
          reading: () => ({ site: { id: 's1' } }),
        },
      },
    },
  ]);
  const sites = buildSubgraphSchema([
    {
      typeDefs: parse(/* GraphQL */ `
        type Site @key(fields: "id") {
          id: ID!
          name: String!
        }
      `),
      resolvers: {
        Site: {
          __resolveReference: (reference: { id: string }) => ({
            id: reference.id,
            name: `Site ${reference.id}`,
          }),
        },
      },
    },
  ]);
  let supergraph: GraphQLSchema;
  beforeAll(async () => {
    const supergraphSdl = await composeLocalSchemasWithApollo([
      { name: 'readings', schema: readings },
      { name: 'sites', schema: sites },
    ]);
    supergraph = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(subschemaConfig) {
        if (subschemaConfig.name === 'READINGS') {
          subschemaConfig.executor = createDefaultExecutor(readings);
        } else if (subschemaConfig.name === 'SITES') {
          subschemaConfig.executor = createDefaultExecutor(sites);
        } else {
          throw new Error(`Unknown subgraph: ${subschemaConfig.name}`);
        }
      },
    });
  });
  it('resolves entity fields from another subgraph when the parent selects an aliased __typename', async () => {
    const result = await normalizedExecutor({
      schema: supergraph,
      document: parse(/* GraphQL */ `
        query {
          reading {
            site {
              id
              name
              type: __typename
            }
          }
        }
      `),
    });
    expect(result).toEqual({
      data: {
        reading: {
          site: {
            id: 's1',
            name: 'Site s1',
            type: 'Site',
          },
        },
      },
    });
  });

  it('resolves entity fields when the client owns the __typename response key', async () => {
    const result = await normalizedExecutor({
      schema: supergraph,
      document: parse(/* GraphQL */ `
        query {
          reading {
            site {
              name
              type: __typename
              __typename: id
            }
          }
        }
      `),
    });
    expect(result).toEqual({
      data: {
        reading: {
          site: {
            name: 'Site s1',
            type: 'Site',
            __typename: 's1',
          },
        },
      },
    });
  });
});
