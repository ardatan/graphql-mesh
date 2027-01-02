import { graphql } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '../../src/stitchSchemas.js';

const catalog = makeExecutableSchema({
  typeDefs: /* GraphQL */ `
    type Query {
      shelf: Shelf!
    }
    type Shelf {
      id: ID!
      item: Item!
    }
    type Item {
      id: ID!
      depot: Depot!
      weight: Int
      other: Int
    }
    type Depot {
      code: ID!
      zone: ID!
    }
  `,
  resolvers: {
    Query: {
      shelf: () => ({
        id: 's1',
        item: { id: 'i1', depot: { code: 'd1', zone: 'z9' }, weight: 4, other: 100 },
      }),
    },
  },
});

const pricing = makeExecutableSchema({
  typeDefs: /* GraphQL */ `
    type Query {
      items(ids: [ID!]!): [Item!]!
      priced(items: [ItemInput!]!): [Item!]!
    }
    input ItemInput {
      id: ID!
      weight: Int
    }
    type Item {
      id: ID!
      price: Int
      shipping: Int
    }
  `,
  resolvers: {
    Query: {
      items: (root, { ids }) => ids.map((id: string) => ({ id, price: id === 'd1' ? 7 : 70 })),
      priced: (root, { items }) =>
        items.map((item: any) => ({ ...item, shipping: item.weight * 2 })),
    },
  },
});

describe('aliased composite and computed merge keys', () => {
  const composite = stitchSchemas({
    subschemas: [
      { schema: catalog },
      {
        schema: pricing,
        merge: {
          Item: {
            selectionSet: '{ store: depot { ref: code } }',
            fieldName: 'items',
            key: ({ store }) => store?.ref,
            argsFromKeys: ids => ({ ids }),
          },
        },
      },
    ],
  });

  it('reads an aliased composite key', async () => {
    const { data, errors } = await graphql({
      schema: composite,
      source: '{ shelf { item { depot { zone } price } } }',
    });
    expect(errors).toBeUndefined();
    expect(data).toEqual({ shelf: { item: { depot: { zone: 'z9' }, price: 7 } } });
  });

  it('keeps a client field that takes a nested name of an aliased composite key', async () => {
    const { data, errors } = await graphql({
      schema: composite,
      source: '{ shelf { item { store: depot { ref: zone } price } } }',
    });
    expect(errors).toBeUndefined();
    expect(data).toEqual({ shelf: { item: { store: { ref: 'z9' }, price: 7 } } });
  });

  const computed = stitchSchemas({
    subschemas: [
      { schema: catalog },
      {
        schema: pricing,
        merge: {
          Item: {
            selectionSet: '{ itemKey: id }',
            fields: { shipping: { selectionSet: '{ load: weight }', computed: true } },
            fieldName: 'priced',
            key: ({ itemKey, load }) => ({ id: itemKey, weight: load }),
            argsFromKeys: items => ({ items }),
          },
        },
      },
    ],
  });

  it('reads an aliased input of a computed field', async () => {
    const { data, errors } = await graphql({
      schema: computed,
      source: '{ shelf { item { load: other shipping } } }',
    });
    expect(errors).toBeUndefined();
    expect(data).toEqual({ shelf: { item: { load: 100, shipping: 8 } } });
  });
});
