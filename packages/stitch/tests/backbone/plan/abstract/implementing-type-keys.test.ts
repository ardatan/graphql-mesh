import { parse, print, validate, type ExecutionResult, type GraphQLSchema } from 'graphql';
import type { Transform } from '@graphql-tools/delegate';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { RenameInterfaceFields, RenameObjectFields, RenameTypes } from '@graphql-tools/wrap';
import { stitchSchemas } from '../../../../src/stitchSchemas.js';

type Target = { field: string; needs?: string; reads?: string };

/** `social` returns the items. Each target has one interface field that needs `needs`. */
function gateway({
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
  });
  const itemType = (type: string) => /* GraphQL */ `
    type ${prefix}${type} implements ${prefix}Item {
      ${key}: ID!
      kind: String
      price(currency: Int): Int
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
      interface ${prefix}Item {
        ${key}: ID!
        kind: String
      }
      ${itemType('Book')}
      ${itemType('Toy')}
    `,
    resolvers: {
      Query: {
        reviews: () => [{ item: item('Book', 'b1') }, { item: item('Toy', 't1') }],
        user: () => ({ id: 'u1', item: item('Book', 'b1') }),
      },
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

  const targetOf = ({ field, needs, reads = 'price' }: Target) => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book(id: ID!, value: Int): Book
          toy(id: ID!, value: Int): Toy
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
          ['book', 'toy'].map(name => [
            name,
            (root: unknown, { id, value }: { id: string; value?: number }) => ({
              id,
              [field]: needs ? `${field} ${id} ${value}` : `${field} ${id}`,
            }),
          ]),
        ),
      },
    });
    const merge = (fieldName: string) => ({
      fieldName,
      selectionSet: '{ id }',
      args: (parent: Record<string, any>) => ({ id: parent.id, value: parent[reads] }),
      fields: needs ? { [field]: { selectionSet: `{ ${needs} }`, computed: true } } : undefined,
    });
    return {
      schema,
      executor: executorOf(field, schema),
      merge: { Book: merge('book'), Toy: merge('toy') },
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

describe('keys and requirements of interface fields that another subschema has', () => {
  const renameKey = (typeName: string, fieldName: string) =>
    fieldName === 'uid' ? 'id' : fieldName;

  it.each([
    {
      name: 'a renamed key',
      options: {
        key: 'uid',
        transforms: [new RenameObjectFields(renameKey), new RenameInterfaceFields(renameKey)],
      },
    },
    {
      name: 'renamed types',
      options: {
        prefix: 'Source',
        transforms: [new RenameTypes(name => name.replace(/^Source/, ''))],
      },
    },
  ])('resolves with $name', async ({ options }) => {
    const run = gateway(options);
    expect((await run('{ reviews { item { title } } }')).result).toEqual({
      data: { reviews: [{ item: { title: 'title b1' } }, { item: { title: 'title t1' } }] },
    });
    expect((await run('{ me { item { title } } }')).result).toEqual({
      data: { me: { item: { title: 'title b1' } } },
    });
  });

  const twoPrices: Target[] = [
    { field: 'title', needs: 'price(currency: 1)' },
    { field: 'label', needs: 'price(currency: 2)' },
  ];

  it.each([
    { a: true, b: true },
    { a: true, b: false },
    { a: false, b: true },
  ])(
    'keeps two argument variants of one requirement apart with a: $a and b: $b',
    async ({ a, b }) => {
      const run = gateway({ targets: twoPrices });
      const item = (id: string, kind: string) => ({
        kind,
        ...(a ? { title: `title ${id} 1` } : {}),
        ...(b ? { label: expect.stringMatching(`label ${id}`) } : {}),
      });
      const selection = 'kind title @include(if: $a) label @include(if: $b)';
      const below = await run(
        `query ($a: Boolean!, $b: Boolean!) { reviews { item { ${selection} } } }`,
        { a, b },
      );
      expect(below.result).toEqual({
        data: { reviews: [{ item: item('b1', 'book') }, { item: item('t1', 'toy') }] },
      });
      expect(below.requests[0]).toContain('__mesh_rss_price: price(currency: 2)');

      const nested = await run(
        `query ($a: Boolean!, $b: Boolean!) { me { item { ${selection} } } }`,
        {
          a,
          b,
        },
      );
      expect(nested.result).toEqual({ data: { me: { item: item('b1', 'book') } } });
      expect(nested.requests[0]).toContain('__mesh_rss_price: price(currency: 2)');
    },
  );

  it('uses one alias for a variant that two fields need', async () => {
    const run = gateway({
      targets: [...twoPrices, { field: 'note', needs: 'price(currency: 2)' }],
    });
    const { result, requests } = await run(`query ($a: Boolean = true, $b: Boolean = true) {
      me { item { title label @include(if: $a) note @include(if: $b) } }
    }`);
    expect(result.errors).toBeUndefined();
    expect(requests[0]!.match(/__mesh_rss_price: price\(currency: 2\)/g)).toHaveLength(4);
    expect(requests[0]).not.toContain('__mesh_rss_price_');
  });

  it.each(['... on Book { price(currency: 3) }', 'price: id'])(
    'keeps the alias of a requirement next to %s',
    async selection => {
      const run = gateway({
        targets: [{ field: 'title', needs: 'needed: price(currency: 1)', reads: 'needed' }],
      });
      const { result, requests } = await run(`{ me { item { ${selection} title } } }`);
      expect(result.errors).toBeUndefined();
      expect(result.data).toMatchObject({ me: { item: { title: 'title b1 1' } } });
      expect(requests[0]).toContain('needed: price(currency: 1)');
    },
  );
});
