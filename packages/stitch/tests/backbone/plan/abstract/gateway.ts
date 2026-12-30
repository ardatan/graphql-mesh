import { parse, print, validate, type ExecutionResult, type GraphQLSchema } from 'graphql';
import type { Transform } from '@graphql-tools/delegate';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { stitchSchemas } from '../../../../src/stitchSchemas.js';

export type Target = {
  field: string;
  needs?: string;
  reads?: string;
  batched?: boolean;
  /** Put the field on the `author` of each item instead of on the item. */
  author?: boolean;
};

/** `social` returns the items. Each target has one interface field that needs `needs`. */
export function gateway({
  key = 'id',
  prefix = '',
  transforms = [],
  targets = [{ field: 'title' }],
}: {
  key?: string;
  prefix?: string;
  transforms?: Transform<any>[];
  targets?: Target[];
} = {}) {
  const requests: string[] = [];
  const executorOf = (
    name: string,
    schema: GraphQLSchema,
  ): ReturnType<typeof executorFromSchema> => {
    const execute = executorFromSchema(schema);
    return request => {
      const document = print(request.document);
      requests.push(`${name} ${document.replace(/\s+/g, ' ')}`);
      const [invalid] = validate(schema, parse(document));
      if (invalid) {
        throw invalid;
      }
      return execute(request);
    };
  };

  const item = (type: string, id: string) => ({
    __typename: prefix + type,
    [key]: id,
    kind: type.toLowerCase(),
    rank: 7,
    maker: {},
    author: { id: `a-${id}` },
  });
  const itemType = (type: string) => /* GraphQL */ `
    type ${prefix}${type} implements ${prefix}Item {
      ${key}: ID!
      kind: String
      rank: Int
      price(currency: Int): Int
      maker: Maker
      author: Author
    }
  `;
  const price = { price: (parent: unknown, { currency }: { currency: number }) => currency };
  const social = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        reviews: [Review]
        user(id: ID!): User
      }
      type Review {
        item: ${prefix}Item
      }
      type User {
        id: ID!
        item: ${prefix}Item
      }
      type Author {
        id: ID!
        price(currency: Int): Int
      }
      type Maker {
        score(currency: Int): Int
        name: String
      }
      interface ${prefix}Item {
        ${key}: ID!
        kind: String
        rank: Int
        author: Author
      }
      ${itemType('Book')}
      ${itemType('Toy')}
    `,
    resolvers: {
      Query: {
        reviews: () => [{ item: item('Book', 'b1') }, { item: item('Toy', 't1') }],
        user: () => ({ id: 'u1', item: item('Book', 'b1') }),
      },
      Maker: { score: price.price },
      Author: price,
      [prefix + 'Book']: price,
      [prefix + 'Toy']: price,
    },
  });
  const accounts = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        me: User
      }
      type User {
        id: ID!
      }
    `,
    resolvers: { Query: { me: () => ({ id: 'u1' }) } },
  });

  const targetOf = ({ field, needs, reads = 'price', batched, author }: Target) => {
    const names = author ? ['author'] : ['book', 'toy'];
    const schema = makeExecutableSchema({
      typeDefs: author
        ? /* GraphQL */ `
            type Query {
              author(id: ID!, value: Int): Author
              authors(ids: [ID!]!, values: [Int]!): [Author]
            }
            type Author {
              id: ID!
              ${field}: String
            }
          `
        : /* GraphQL */ `
        type Query {
          book(id: ID!, value: Int): Book
          toy(id: ID!, value: Int): Toy
          books(ids: [ID!]!, values: [Int]!): [Book]
          toys(ids: [ID!]!, values: [Int]!): [Toy]
        }
        interface Item {
          id: ID!
          ${field}: String
        }
        type Book implements Item {
          id: ID!
          ${field}: String
        }
        type Toy implements Item {
          id: ID!
          ${field}: String
        }
      `,
      resolvers: {
        Query: Object.fromEntries(
          names.flatMap(name => {
            const one = (id: string, value?: number) => ({
              id,
              [field]: needs ? `${field} ${id} ${value}` : `${field} ${id}`,
            });
            return [
              [name, (root: unknown, { id, value }: any) => one(id, value)],
              [
                `${name}s`,
                (root: unknown, { ids, values }: any) =>
                  ids.map((id: string, i: number) => one(id, values[i])),
              ],
            ];
          }),
        ),
      },
    });
    const read = (parent: Record<string, any>) => ({
      id: parent.id,
      value: reads.split('.').reduce((value, name) => value?.[name], parent),
    });
    const merge = (fieldName: string) => ({
      selectionSet: '{ id }',
      ...(batched
        ? {
            fieldName: `${fieldName}s`,
            key: read,
            argsFromKeys: (keys: readonly any[]) => ({
              ids: keys.map(k => k.id),
              values: keys.map(k => k.value),
            }),
          }
        : { fieldName, args: read }),
      fields: needs ? { [field]: { selectionSet: `{ ${needs} }`, computed: true } } : undefined,
    });
    return {
      schema,
      executor: executorOf(field, schema),
      merge: author ? { Author: merge('author') } : { Book: merge('book'), Toy: merge('toy') },
    };
  };

  const schema = stitchSchemas({
    subschemas: [
      { schema: accounts },
      {
        schema: social,
        executor: executorOf('social', social),
        transforms,
        merge: {
          User: {
            fieldName: 'user',
            selectionSet: '{ id }',
            args: ({ id }: { id: string }) => ({ id }),
          },
        },
      },
      ...targets.map(targetOf),
    ],
  });

  return async (query: string, variableValues?: Record<string, unknown>) => {
    requests.length = 0;
    const result = (await normalizedExecutor({
      schema,
      document: parse(query),
      variableValues,
    })) as ExecutionResult;
    return { result, requests: [...requests] };
  };
}
