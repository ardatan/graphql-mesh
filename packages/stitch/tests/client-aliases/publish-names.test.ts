import { buildSchema, Kind, parse, type OperationDefinitionNode } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { clonePlainPublishData } from '../../src/backbone/pubsub/publish/run.js';
import { stitchSchemas } from '../../src/stitchSchemas.js';
import {
  detailIdHintResolvers,
  detailIdHintTypeDefs,
  expectIsolatedId,
  idHintResolvers,
  idHintTypeDefs,
  publishRaw,
} from './helpers.js';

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
});

const publishCopySchema = buildSchema(/* GraphQL */ `
  type Detail {
    id: ID
    title: String
  }
  type Owner {
    name: String
    detail: Detail
  }
  type Side {
    detail: Detail
  }
  scalar JSON
  type Item {
    left: Owner
    right: Owner
    leftSide: Side
    rightSide: Side
    meta: JSON
  }
  type Query {
    item: Item
  }
  type Mutation {
    touch: Item
  }
`);

function copyPublished(query: string, data: unknown): unknown {
  const operation = parse(query).definitions.find(
    (definition): definition is OperationDefinitionNode =>
      definition.kind === Kind.OPERATION_DEFINITION,
  );
  return clonePlainPublishData(
    data,
    publishCopySchema.getMutationType()!,
    operation!.selectionSet,
    publishCopySchema,
    {},
    new Map([['__stitch_alias_id', 'id']]),
  );
}

describe('published copy of a shared record', () => {
  it('restores client names when the same object is selected with different fields', () => {
    const detail = { __typename: 'Detail', id: 'd', __stitch_alias_id: 'Title' };
    const owner = { __typename: 'Owner', name: 'Ann', detail };
    const copied = copyPublished(
      'mutation { touch { left { name } right { name detail { __stitch_alias_id: title } } } }',
      {
        __typename: 'Mutation',
        touch: { __typename: 'Item', left: owner, right: owner },
      },
    ) as {
      touch: { right: { detail: { id?: string; __stitch_alias_id?: string } } };
    };
    expect(copied.touch.right.detail.id).toBe('Title');
    expect(copied.touch.right.detail.__stitch_alias_id).toBeUndefined();
  });

  it('does not let an alias from another path overwrite a selected field', () => {
    const detail = {
      __typename: 'Detail',
      id: 'd',
      __stitch_alias_id: 'T',
      __stitch_key_id_0: 'd',
    };
    const copied = copyPublished(
      'mutation { touch { leftSide { detail { id } } rightSide { detail { __stitch_alias_id: title } } } }',
      {
        __typename: 'Mutation',
        touch: {
          __typename: 'Item',
          leftSide: { __typename: 'Side', detail },
          rightSide: { __typename: 'Side', detail },
        },
      },
    ) as {
      touch: {
        leftSide: { detail: { id: string; __stitch_key_id_0: string } };
        rightSide: { detail: { id: string; __stitch_key_id_0: string } };
      };
    };
    expect(copied.touch.leftSide.detail).toEqual({
      __typename: 'Detail',
      id: 'd',
      __stitch_key_id_0: 'd',
    });
    expect(copied.touch.rightSide.detail.id).toBe('T');
    expect(copied.touch.rightSide.detail.__stitch_key_id_0).toBe('d');
  });

  it('reuses one opaque copy when a scalar shares a child', () => {
    const leaf = { n: 1 };
    const copied = copyPublished('mutation { touch { meta } }', {
      __typename: 'Mutation',
      touch: {
        __typename: 'Item',
        meta: { left: leaf, right: leaf },
      },
    }) as { touch: { meta: { left: { n: number }; right: { n: number } } } };
    expect(copied.touch.meta.left).toEqual({ n: 1 });
    expect(copied.touch.meta.left).toBe(copied.touch.meta.right);
  });
});
