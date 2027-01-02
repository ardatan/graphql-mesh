import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '../../src/stitchSchemas.js';
import {
  detailIdHintResolvers,
  detailIdHintTypeDefs,
  expectIsolatedId,
  publishRaw,
} from './helpers.js';

describe('published mutation data follows fragment conditions', () => {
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

  it('ignores a named fragment whose type does not match the published value', async () => {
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
                detail: Detail
              }
              type Other {
                other: Detail
              }
              union Result = Item | Other
              type Query {
                item: Item
              }
              type Mutation {
                touch: Result @pubsubPublish(pubsubTopic: "touched")
              }
            `,
            resolvers: {
              Query: { item: () => ({ detail: { id: 'd', title: 'Title' } }) },
              Mutation: {
                touch: () => ({ detail: { id: 'd', title: 'Title' } }),
              },
              Result: {
                __resolveType: (value: { detail?: unknown; other?: unknown }) =>
                  value.other != null ? 'Other' : 'Item',
              },
            },
          }),
        },
      ],
      typeDefs: detailIdHintTypeDefs,
      resolvers: detailIdHintResolvers,
    });
    const query = `
      mutation { touch { ...OtherPart ...ItemPart } }
      fragment OtherPart on Other { shared: other { id: title } }
      fragment ItemPart on Item { shared: detail { id: title } }
    `;
    expectIsolatedId(schema, query);
    const { result, raw } = await publishRaw(schema, query);
    expect(result).toEqual({ data: { touch: { shared: { id: 'Title' } } } });
    expect(raw).toMatchObject({ touch: { shared: { id: 'Title' } } });
    expect(JSON.stringify(raw)).not.toContain('__stitch_alias_id');
  });
});
