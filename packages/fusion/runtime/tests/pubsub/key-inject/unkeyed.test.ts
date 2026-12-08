import { buildSchema, GraphQLScalarType, Kind, parse, print, type ExecutionResult } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getBackboneExecutorBySchema, stitchSchemas } from '@graphql-tools/stitch';
import { handleFederationSupergraph } from '../../../src/federation/supergraph.js';
import { wrapExecutorWithPubsubPublish } from '../../../src/pubsubPublish.js';

function epochMillisScalar() {
  return new GraphQLScalarType({
    name: 'EpochMillis',
    serialize(value) {
      if (typeof value !== 'number') {
        throw new TypeError('EpochMillis.serialize expects number');
      }
      return new Date(value).toISOString();
    },
    parseValue(value) {
      if (typeof value !== 'string') {
        throw new TypeError('EpochMillis.parseValue expects string');
      }
      return Date.parse(value);
    },
    parseLiteral(ast) {
      if (ast.kind !== Kind.STRING) {
        throw new TypeError('EpochMillis.parseLiteral expects string');
      }
      return Date.parse(ast.value);
    },
  });
}

describe('gateway @pubsubPublish key inject: unkeyed projection', () => {
  it('projects unkeyed payloads through inline fragments and omits sibling inject sources', async () => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubPublish"]) {
        query: Query
        mutation: Mutation
      }

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE
      directive @join__type(graph: join__Graph!) repeatable on OBJECT
      directive @join__directive(
        graphs: [join__Graph!]
        name: String!
        args: join__DirectiveArguments
      ) repeatable on FIELD_DEFINITION
      directive @link(url: String, import: [link__Import]) repeatable on SCHEMA

      scalar join__DirectiveArguments
      scalar link__Import
      enum join__Graph {
        EVENTS @join__graph(name: "events", url: "http://localhost:4001/graphql")
      }

      type Query @join__type(graph: EVENTS) {
        hello: String
      }

      type Mutation @join__type(graph: EVENTS) {
        updateItem: Item!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "item_updated" }
          )
        auditItem: Item!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "item_audited", selection: "{ secret }" }
          )
      }

      type Item @join__type(graph: EVENTS) {
        id: ID!
        name: String!
        secret: String
      }
    `;
    const unifiedGraph = buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true });
    const published: Array<{ topic: string; payload: unknown }> = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe: () => (async function* () {})(),
    };
    const { executor } = handleFederationSupergraph({
      unifiedGraph,
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute() {
        return {
          data: {
            updateItem: { id: '1', name: 'One', secret: 'nope' },
          },
        };
      },
    });

    await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateItem {
            ... on Item {
              name
            }
          }
        }
      `),
      context: { pubsub },
    });
    expect(published).toEqual([{ topic: 'item_updated', payload: { name: 'One' } }]);
  });

  it('merges repeated list selections once for unkeyed publish', async () => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubPublish"]) {
        query: Query
        mutation: Mutation
      }

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE
      directive @join__type(graph: join__Graph!) repeatable on OBJECT
      directive @join__directive(
        graphs: [join__Graph!]
        name: String!
        args: join__DirectiveArguments
      ) repeatable on FIELD_DEFINITION
      directive @link(url: String, import: [link__Import]) repeatable on SCHEMA

      scalar join__DirectiveArguments
      scalar link__Import
      enum join__Graph {
        EVENTS @join__graph(name: "events", url: "http://localhost:4001/graphql")
      }

      type Query @join__type(graph: EVENTS) {
        hello: String
      }

      type Mutation @join__type(graph: EVENTS) {
        updateItem: Item!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "item_updated" }
          )
      }

      type Item @join__type(graph: EVENTS) {
        details: [ItemDetails!]!
      }

      type ItemDetails @join__type(graph: EVENTS) {
        first: String
        second: String
      }
    `;
    const unifiedGraph = buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true });
    const published: Array<{ topic: string; payload: unknown }> = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe: () => (async function* () {})(),
    };
    const { executor } = handleFederationSupergraph({
      unifiedGraph,
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute() {
        return {
          data: {
            updateItem: {
              details: [
                { first: 'a', second: 'b' },
                { first: 'c', second: 'd' },
              ],
            },
          },
        };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateItem {
            details {
              first
            }
            details {
              second
            }
          }
        }
      `),
      context: { pubsub },
    });
    expect(mutRes).toEqual({
      data: {
        updateItem: {
          details: [
            { first: 'a', second: 'b' },
            { first: 'c', second: 'd' },
          ],
        },
      },
    });
    expect(published).toEqual([
      {
        topic: 'item_updated',
        payload: {
          details: [
            { first: 'a', second: 'b' },
            { first: 'c', second: 'd' },
          ],
        },
      },
    ]);
  });

  it('honors @skip and merges nested unkeyed selections', async () => {
    const supergraphSdl = /* GraphQL */ `
      schema
        @link(url: "https://specs.apollo.dev/link/v1.0")
        @link(url: "https://specs.apollo.dev/join/v0.5", for: EXECUTION)
        @link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubPublish"]) {
        query: Query
        mutation: Mutation
      }

      directive @join__graph(name: String!, url: String!) on ENUM_VALUE
      directive @join__type(graph: join__Graph!) repeatable on OBJECT
      directive @join__directive(
        graphs: [join__Graph!]
        name: String!
        args: join__DirectiveArguments
      ) repeatable on FIELD_DEFINITION
      directive @link(url: String, import: [link__Import]) repeatable on SCHEMA

      scalar join__DirectiveArguments
      scalar link__Import
      enum join__Graph {
        EVENTS @join__graph(name: "events", url: "http://localhost:4001/graphql")
      }

      type Query @join__type(graph: EVENTS) {
        hello: String
      }

      type Mutation @join__type(graph: EVENTS) {
        updateItem: Item!
          @join__directive(
            graphs: [EVENTS]
            name: "pubsubPublish"
            args: { pubsubTopic: "item_updated" }
          )
      }

      type Item @join__type(graph: EVENTS) {
        name: String!
        secret: String
        details: ItemDetails
      }

      type ItemDetails @join__type(graph: EVENTS) {
        first: String
        second: String
      }
    `;
    const unifiedGraph = buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true });
    const published: Array<{ topic: string; payload: unknown }> = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe: () => (async function* () {})(),
    };
    const { executor } = handleFederationSupergraph({
      unifiedGraph,
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute() {
        return {
          data: {
            updateItem: {
              name: 'One',
              secret: 'nope',
              details: { first: 'a', second: 'b' },
            },
          },
        };
      },
    });

    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation ($skipSecret: Boolean!) {
          updateItem {
            name
            secret @skip(if: $skipSecret)
            details {
              first
            }
            details {
              second
            }
          }
        }
      `),
      variables: { skipSecret: true },
      context: { pubsub },
    });
    expect(mutRes).toEqual({
      data: {
        updateItem: {
          name: 'One',
          details: { first: 'a', second: 'b' },
        },
      },
    });
    expect(published).toEqual([
      {
        topic: 'item_updated',
        payload: { name: 'One', details: { first: 'a', second: 'b' } },
      },
    ]);
  });

  it('publishes completed client scalar values for unkeyed leaf mutations', async () => {
    const millis = 0;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION
        scalar EpochMillis
        type Query {
          ping: String
        }
        type Mutation {
          tick: EpochMillis! @pubsubPublish(pubsubTopic: "ticked")
        }
      `,
      resolvers: {
        EpochMillis: epochMillisScalar(),
        Mutation: { tick: () => millis },
      },
    });

    const published: Array<{ topic: string; payload: unknown }> = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe: () => (async function* () {})(),
    };
    const executor = wrapExecutorWithPubsubPublish(schema, getBackboneExecutorBySchema(schema));
    const mutRes = await executor({
      document: parse(/* GraphQL */ `
        mutation {
          tick
        }
      `),
      context: { pubsub },
    });
    const iso = new Date(millis).toISOString();
    expect(mutRes).toEqual({ data: { tick: iso } });
    expect(published).toEqual([{ topic: 'ticked', payload: iso }]);
  });

  it('does not publish when client projection rejects a non-null scalar', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION
        scalar EpochMillis
        type Query {
          ping: String
        }
        type Mutation {
          tick: EpochMillis! @pubsubPublish(pubsubTopic: "ticked")
        }
      `,
      resolvers: {
        EpochMillis: epochMillisScalar(),
        Mutation: { tick: () => 'not-a-number' },
      },
    });

    const published: Array<{ topic: string; payload: unknown }> = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe: () => (async function* () {})(),
    };
    const executor = wrapExecutorWithPubsubPublish(schema, getBackboneExecutorBySchema(schema));
    const mutRes = (await executor({
      document: parse(/* GraphQL */ `
        mutation {
          tick
        }
      `),
      context: { pubsub },
    })) as ExecutionResult;
    expect(mutRes.data).toBeNull();
    expect(published).toEqual([]);
  });

  it('clones cyclic plain scalar values without failing the mutation', async () => {
    const cyclic: Record<string, unknown> = { label: 'loop' };
    cyclic.self = cyclic;
    const Cyclic = new GraphQLScalarType({
      name: 'Cyclic',
      serialize(value) {
        return value;
      },
      parseValue(value) {
        return value;
      },
      parseLiteral(ast) {
        if (ast.kind !== Kind.STRING) {
          throw new TypeError('Cyclic.parseLiteral expects string');
        }
        return ast.value;
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION
        scalar Cyclic
        type Query {
          ping: String
        }
        type Mutation {
          stamp: Cyclic! @pubsubPublish(pubsubTopic: "stamped")
        }
      `,
      resolvers: {
        Cyclic,
        Mutation: { stamp: () => cyclic },
      },
    });
    const published: Array<{ topic: string; payload: unknown }> = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe: () => (async function* () {})(),
    };
    const executor = wrapExecutorWithPubsubPublish(schema, getBackboneExecutorBySchema(schema));
    const mutRes = (await executor({
      document: parse(/* GraphQL */ `
        mutation {
          stamp
        }
      `),
      context: { pubsub },
    })) as ExecutionResult;
    expect(mutRes.errors).toBeUndefined();
    expect(mutRes.data).toEqual({ stamp: cyclic });
    expect(published).toHaveLength(1);
    expect(published[0]?.topic).toBe('stamped');
    const payload = published[0]?.payload as Record<string, unknown>;
    expect(payload).toMatchObject({ label: 'loop' });
    expect(payload.self).toBe(payload);
  });

  it('publishes completed null when projection nulls a nullable list', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION
        scalar EpochMillis
        type Query {
          ping: String
        }
        type Item {
          ticks: [EpochMillis!]
        }
        type Mutation {
          updateItem: Item! @pubsubPublish(pubsubTopic: "item_updated")
        }
      `,
      resolvers: {
        EpochMillis: epochMillisScalar(),
        Mutation: {
          updateItem: () => ({ ticks: ['not-a-number'] }),
        },
      },
    });
    const published: Array<{ topic: string; payload: unknown }> = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe: () => (async function* () {})(),
    };
    const executor = wrapExecutorWithPubsubPublish(schema, getBackboneExecutorBySchema(schema));
    const mutRes = (await executor({
      document: parse(/* GraphQL */ `
        mutation {
          updateItem {
            ticks
          }
        }
      `),
      context: { pubsub },
    })) as ExecutionResult;
    expect(mutRes.data).toEqual({ updateItem: { ticks: null } });
    expect(published).toEqual([{ topic: 'item_updated', payload: { ticks: null } }]);
  });

  it('does not re-serialize completed client leaves for non-idempotent scalars', async () => {
    const Counter = new GraphQLScalarType({
      name: 'Counter',
      serialize(value) {
        if (typeof value !== 'number') {
          throw new TypeError('Counter.serialize expects number');
        }
        return value + 1;
      },
      parseValue(value) {
        if (typeof value !== 'number') {
          throw new TypeError('Counter.parseValue expects number');
        }
        return value;
      },
      parseLiteral(ast) {
        if (ast.kind !== Kind.INT) {
          throw new TypeError('Counter.parseLiteral expects int');
        }
        return Number(ast.value);
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION
        scalar Counter
        type Query {
          ping: String
        }
        type Mutation {
          bump: Counter! @pubsubPublish(pubsubTopic: "bumped")
        }
      `,
      resolvers: {
        Counter,
        Mutation: { bump: () => 0 },
      },
    });
    const published: Array<{ topic: string; payload: unknown }> = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe: () => (async function* () {})(),
    };
    const executor = wrapExecutorWithPubsubPublish(schema, getBackboneExecutorBySchema(schema));
    const mutRes = (await executor({
      document: parse(/* GraphQL */ `
        mutation {
          bump
        }
      `),
      context: { pubsub },
    })) as ExecutionResult;
    expect(mutRes).toEqual({ data: { bump: 1 } });
    expect(published).toEqual([{ topic: 'bumped', payload: 1 }]);
  });

  it('publishes serialized Counter leaves on the root-proxy path', async () => {
    const Counter = new GraphQLScalarType({
      name: 'Counter',
      serialize(value) {
        if (typeof value !== 'number') {
          throw new TypeError('Counter.serialize expects number');
        }
        return value + 1;
      },
      parseValue(value) {
        if (typeof value !== 'number') {
          throw new TypeError('Counter.parseValue expects number');
        }
        return value;
      },
      parseLiteral(ast) {
        if (ast.kind !== Kind.INT) {
          throw new TypeError('Counter.parseLiteral expects int');
        }
        return Number(ast.value);
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION
        scalar Counter
        type Query {
          ping: String
        }
        type Mutation {
          bump: Counter! @pubsubPublish(pubsubTopic: "bumped")
        }
      `,
      resolvers: {
        Counter,
        Mutation: { bump: () => 0 },
      },
    });
    const published: Array<{ topic: string; payload: unknown }> = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe: () => (async function* () {})(),
    };
    const executor = wrapExecutorWithPubsubPublish(schema, getBackboneExecutorBySchema(schema));
    // Truthy `info` selects the root-proxy projection path (preserve local leaves).
    const mutRes = (await executor({
      document: parse(/* GraphQL */ `
        mutation {
          bump
        }
      `),
      context: { pubsub },
      info: { schema } as any,
    })) as ExecutionResult;
    // Executor result stays gateway-internal for graphql-js to serialize once.
    expect(mutRes.data).toEqual({ bump: 0 });
    expect(published).toEqual([{ topic: 'bumped', payload: 1 }]);
  });

  it('does not publish invalid null items for non-null list leaves on root-proxy', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION
        type Query {
          ping: String
        }
        type Mutation {
          ticks: [Int!]! @pubsubPublish(pubsubTopic: "ticked")
        }
      `,
      resolvers: {
        Mutation: { ticks: () => [0, null] },
      },
    });
    const published: Array<{ topic: string; payload: unknown }> = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe: () => (async function* () {})(),
    };
    const executor = wrapExecutorWithPubsubPublish(schema, getBackboneExecutorBySchema(schema));
    const mutRes = (await executor({
      document: parse(/* GraphQL */ `
        mutation {
          ticks
        }
      `),
      context: { pubsub },
      info: { schema } as any,
    })) as ExecutionResult;
    // Client result stays internal; publish must not send [0, null].
    expect(mutRes.data).toEqual({ ticks: [0, null] });
    expect(published).toEqual([]);
  });

  it('nulls only failed nullable list items for root-proxy publish', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Query {
                ping: String
              }
            `,
            resolvers: { Query: { ping: () => 'pong' } },
          }),
        },
      ],
      typeDefs: /* GraphQL */ `
        directive @pubsubPublish(pubsubTopic: String!, selection: String) on FIELD_DEFINITION
        scalar EpochMillis
        type Query {
          ping: String
        }
        type Mutation {
          ticks: [EpochMillis]! @pubsubPublish(pubsubTopic: "ticked")
        }
      `,
      resolvers: {
        EpochMillis: epochMillisScalar(),
        Mutation: { ticks: () => [1_700_000_000_000, 'bad'] },
      },
    });
    const published: Array<{ topic: string; payload: unknown }> = [];
    const pubsub = {
      publish(topic: string, payload: unknown) {
        published.push({ topic, payload });
      },
      subscribe: () => (async function* () {})(),
    };
    const executor = wrapExecutorWithPubsubPublish(schema, getBackboneExecutorBySchema(schema));
    const mutRes = (await executor({
      document: parse(/* GraphQL */ `
        mutation {
          ticks
        }
      `),
      context: { pubsub },
      info: { schema } as any,
    })) as ExecutionResult;
    expect(mutRes.data).toEqual({ ticks: [1_700_000_000_000, 'bad'] });
    expect(published).toEqual([
      {
        topic: 'ticked',
        payload: [new Date(1_700_000_000_000).toISOString(), null],
      },
    ]);
  });
});
