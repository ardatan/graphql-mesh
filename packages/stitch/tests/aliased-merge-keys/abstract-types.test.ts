import { graphql } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '../../src/stitchSchemas.js';

const media = makeExecutableSchema({
  typeDefs: /* GraphQL */ `
    type Query {
      media: Media!
      shelf: Shelf!
    }
    type Shelf {
      media: Media!
    }
    interface Media {
      id: ID!
    }
    type Book implements Media {
      id: ID!
      title: ID!
    }
  `,
  resolvers: {
    Query: {
      media: () => ({ __typename: 'Book', id: 'b1', title: 't1' }),
      shelf: () => ({ media: { __typename: 'Book', id: 'b1', title: 't1' } }),
    },
  },
});

const ratings = makeExecutableSchema({
  typeDefs: /* GraphQL */ `
    type Query {
      books(ids: [ID!]!): [Book!]!
    }
    type Book {
      id: ID!
      rating: Int
    }
  `,
  resolvers: {
    Query: {
      books: (root, { ids }) => ids.map((id: string) => ({ id, rating: id === 'b1' ? 4 : 1 })),
    },
  },
});

const schema = stitchSchemas({
  subschemas: [
    { schema: media },
    {
      schema: ratings,
      merge: {
        Book: {
          selectionSet: '{ id bookKey: id }',
          fieldName: 'books',
          key: ({ bookKey }) => bookKey,
          argsFromKeys: ids => ({ ids }),
        },
      },
    },
  ],
});

describe('aliased merge keys on interfaces', () => {
  it('loads a field of a concrete type under an interface root', async () => {
    const { data, errors } = await graphql({
      schema,
      source: '{ media { id ... on Book { bookKey: title rating } } }',
    });
    expect(errors).toBeUndefined();
    expect(data).toEqual({ media: { id: 'b1', bookKey: 't1', rating: 4 } });
  });

  it('loads a field of a concrete type under a nested interface', async () => {
    const { data, errors } = await graphql({
      schema,
      source: '{ shelf { media { ... on Book { rating } } } }',
    });
    expect(errors).toBeUndefined();
    expect(data).toEqual({ shelf: { media: { rating: 4 } } });
  });
});
