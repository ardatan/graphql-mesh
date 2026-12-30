import { parse } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getBackboneExecutorBySchema } from '../../src/backbone/index.js';
import { setStitchPublishResult } from '../../src/backbone/pubsub/publish/plan.js';
import { stitchSchemas } from '../../src/stitchSchemas.js';
import {
  detailIdHintResolvers,
  detailIdHintTypeDefs,
  expectIsolatedId,
  idHintResolvers,
  idHintTypeDefs,
} from './helpers.js';

async function publishRaw(
  schema: ReturnType<typeof stitchSchemas>,
  query: string,
): Promise<{ result: unknown; raw: Record<string, unknown> | undefined }> {
  let raw: Record<string, unknown> | undefined;
  const context = {};
  setStitchPublishResult(context, args => {
    raw = args.rawData;
  });
  const result = await getBackboneExecutorBySchema(schema)({
    document: parse(query),
    context,
  });
  return { result, raw };
}

describe('published mutation data keeps client response names', () => {
  it('leaves keys inside a JSON scalar unchanged', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              directive @pubsubPublish(pubsubTopic: String!) on FIELD_DEFINITION
              scalar JSON
              type Item {
                id: ID!
                title: String
                meta: JSON
              }
              type Query {
                item: Item
              }
              type Mutation {
                touch: Item @pubsubPublish(pubsubTopic: "touched")
              }
            `,
            resolvers: {
              Query: { item: () => ({ id: '1', title: 'Title', meta: {} }) },
              Mutation: {
                touch: () => ({
                  id: '1',
                  title: 'Title',
                  meta: { __stitch_alias_id: 'payload', id: 'keep' },
                }),
              },
              JSON: {
                __serialize: (value: unknown) => value,
                __parseValue: (value: unknown) => value,
                __parseLiteral: () => null,
              },
            },
          }),
        },
      ],
      typeDefs: idHintTypeDefs,
      resolvers: idHintResolvers,
    });
    const query = 'mutation { touch { id: title meta } }';
    expectIsolatedId(schema, query);
    const { result, raw } = await publishRaw(schema, query);
    expect(result).toEqual({
      data: { touch: { id: 'Title', meta: { __stitch_alias_id: 'payload', id: 'keep' } } },
    });
    expect(raw).toMatchObject({
      touch: { id: 'Title', meta: { __stitch_alias_id: 'payload', id: 'keep' } },
    });
  });

  it('restores client names in a non-null list of items', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              directive @pubsubPublish(pubsubTopic: String!) on FIELD_DEFINITION
              type Item {
                id: ID!
                title: String
              }
              type Query {
                item: Item
              }
              type Mutation {
                touch: [Item!]! @pubsubPublish(pubsubTopic: "touched")
              }
            `,
            resolvers: {
              Query: { item: () => ({ id: '1', title: 'Title' }) },
              Mutation: { touch: () => [{ id: '1', title: 'Title' }] },
            },
          }),
        },
      ],
      typeDefs: idHintTypeDefs,
      resolvers: idHintResolvers,
    });
    const query = 'mutation { touch { id: title } }';
    expectIsolatedId(schema, query);
    const { result, raw } = await publishRaw(schema, query);
    expect(result).toEqual({ data: { touch: [{ id: 'Title' }] } });
    expect(raw).toMatchObject({ touch: [{ id: 'Title' }] });
    expect(JSON.stringify(raw)).not.toContain('__stitch_alias_id');
  });

  it('restores nested client names from every repeated mutation selection', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              directive @pubsubPublish(pubsubTopic: String!) on FIELD_DEFINITION
              type Detail {
                id: ID!
                title: String
              }
              type Item {
                id: ID!
                left: Detail
                right: Detail
              }
              type Query {
                item: Item
              }
              type Mutation {
                touch: Item @pubsubPublish(pubsubTopic: "touched")
              }
            `,
            resolvers: {
              Query: {
                item: () => ({
                  id: '1',
                  left: { id: 'l', title: 'Left' },
                  right: { id: 'r', title: 'Right' },
                }),
              },
              Mutation: {
                touch: () => ({
                  id: '1',
                  left: { id: 'l', title: 'Left' },
                  right: { id: 'r', title: 'Right' },
                }),
              },
            },
          }),
        },
      ],
      typeDefs: [idHintTypeDefs, detailIdHintTypeDefs],
      resolvers: { ...idHintResolvers, ...detailIdHintResolvers },
    });
    const query = 'mutation { touch { left { id: title } } touch { right { id: title } } }';
    expectIsolatedId(schema, query);
    const { result, raw } = await publishRaw(schema, query);
    expect(result).toEqual({
      data: { touch: { left: { id: 'Left' }, right: { id: 'Right' } } },
    });
    expect(raw).toMatchObject({
      touch: { left: { id: 'Left' }, right: { id: 'Right' } },
    });
    expect(JSON.stringify(raw)).not.toContain('__stitch_alias_id');
  });

  it('restores nested client names selected through an interface fragment', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              directive @pubsubPublish(pubsubTopic: String!) on FIELD_DEFINITION
              type Detail {
                id: ID!
                title: String
              }
              interface HasDetails {
                detail: Detail
              }
              type Item implements HasDetails {
                id: ID!
                detail: Detail
              }
              type Query {
                item: Item
              }
              type Mutation {
                touch: Item @pubsubPublish(pubsubTopic: "touched")
              }
            `,
            resolvers: {
              Query: {
                item: () => ({ id: '1', detail: { id: 'd', title: 'Title' } }),
              },
              Mutation: {
                touch: () => ({ id: '1', detail: { id: 'd', title: 'Title' } }),
              },
              HasDetails: { __resolveType: () => 'Item' },
            },
          }),
        },
      ],
      typeDefs: detailIdHintTypeDefs,
      resolvers: detailIdHintResolvers,
    });
    const query = 'mutation { touch { ... on HasDetails { detail { id: title } } } }';
    expectIsolatedId(schema, query);
    const { result, raw } = await publishRaw(schema, query);
    expect(result).toEqual({ data: { touch: { detail: { id: 'Title' } } } });
    expect(raw).toMatchObject({ touch: { detail: { id: 'Title' } } });
    expect(JSON.stringify(raw)).not.toContain('__stitch_alias_id');
  });

  it('restores nested client names selected through a named fragment', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              directive @pubsubPublish(pubsubTopic: String!) on FIELD_DEFINITION
              type Detail {
                id: ID!
                title: String
              }
              type Item {
                id: ID!
                detail: Detail
              }
              type Query {
                item: Item
              }
              type Mutation {
                touch: Item @pubsubPublish(pubsubTopic: "touched")
              }
            `,
            resolvers: {
              Query: {
                item: () => ({ id: '1', detail: { id: 'd', title: 'Title' } }),
              },
              Mutation: {
                touch: () => ({ id: '1', detail: { id: 'd', title: 'Title' } }),
              },
            },
          }),
        },
      ],
      typeDefs: detailIdHintTypeDefs,
      resolvers: detailIdHintResolvers,
    });
    const query = `
      mutation {
        touch { ...ItemDetail }
        touch { ...ItemDetail }
      }
      fragment ItemDetail on Item {
        detail { id: title }
      }
    `;
    expectIsolatedId(schema, query);
    const { result, raw } = await publishRaw(schema, query);
    expect(result).toEqual({ data: { touch: { detail: { id: 'Title' } } } });
    expect(raw).toMatchObject({ touch: { detail: { id: 'Title' } } });
    expect(JSON.stringify(raw)).not.toContain('__stitch_alias_id');
  });
});
