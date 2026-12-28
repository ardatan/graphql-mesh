import {
  buildSchema,
  execute,
  GraphQLError,
  parse,
  print,
  type OperationDefinitionNode,
} from 'graphql';
import { createDefaultExecutor, type SubschemaConfig } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import {
  parseSelectionSet,
  type ExecutionRequest,
  type ExecutionResult,
  type Executor,
} from '@graphql-tools/utils';
import { getBackboneExecutorBySchema } from '../../src/backbone/index.js';
import {
  buildBatchedMergeDocument,
  restoreMergeFieldAliases,
} from '../../src/backbone/mergeEntry.js';
import { stitchSchemas } from '../../src/stitchSchemas.js';

const conflictSchema = buildSchema(/* GraphQL */ `
  scalar _Any
  type CartItem {
    shippingWeightGrams: Int!
  }
  type Variant {
    shippingWeightGrams: Int
    shippingClass: String
  }
  union _Entity = CartItem | Variant
  type Query {
    _entities(representations: [_Any!]!): [_Entity]!
  }
`);

const compatibleSchema = buildSchema(/* GraphQL */ `
  scalar _Any
  type User {
    reviews: [String]
  }
  type Product {
    reviews: [String]
  }
  union _Entity = User | Product
  type Query {
    _entities(representations: [_Any!]!): [_Entity]!
  }
`);

const entry = {
  fieldName: '_entities',
  key: (parent: { id: string }) => parent.id,
  argsFromKeys: (keys: readonly unknown[]) => ({ representations: keys }),
};

describe('BatchFetch field aliases for conflicting selections', () => {
  it('aliases conflicting fields inside one _entities selection', () => {
    const built = buildBatchedMergeDocument(
      conflictSchema,
      entry,
      [
        {
          alias: '_e0',
          entityTypeName: 'CartItem',
          selectionSet: parseSelectionSet('{ shippingWeightGrams }'),
        },
        {
          alias: '_e1',
          entityTypeName: 'Variant',
          selectionSet: parseSelectionSet('{ shippingWeightGrams shippingClass }'),
        },
      ],
      'Checkout1',
    );
    expect(built).not.toBeNull();
    const printed = print(built!.document);
    expect(printed).toContain('_entities(representations: $representations)');
    expect(printed).not.toContain('_e0: _entities');
    expect(printed).not.toContain('_e1: _entities');
    expect(printed).toContain('a0_shippingWeightGrams: shippingWeightGrams');
    expect(printed).toContain('a1_shippingWeightGrams: shippingWeightGrams');
    expect(printed).toContain('shippingClass');
    expect(built!.fieldAliasRestores?.[0]?.renames).toEqual({
      a0_shippingWeightGrams: 'shippingWeightGrams',
    });
    expect(built!.fieldAliasRestores?.[1]?.renames).toEqual({
      a1_shippingWeightGrams: 'shippingWeightGrams',
    });
  });

  it('leaves a compatible overlapping selection unaliased', () => {
    const built = buildBatchedMergeDocument(compatibleSchema, entry, [
      {
        entityTypeName: 'User',
        selectionSet: parseSelectionSet('{ reviews }'),
      },
      {
        entityTypeName: 'Product',
        selectionSet: parseSelectionSet('{ reviews }'),
      },
    ]);
    const printed = print(built!.document);
    expect(printed).toContain('... on User');
    expect(printed).toContain('... on Product');
    expect(printed).toContain('reviews');
    expect(printed).not.toContain(': reviews');
    expect(built!.fieldAliasRestores).toBeUndefined();
  });

  it('renames aliased entity fields back to the client response keys', () => {
    const entity = { a0_shippingWeightGrams: 7, __typename: 'CartItem' };
    restoreMergeFieldAliases(entity, {
      renames: { a0_shippingWeightGrams: 'shippingWeightGrams' },
    });
    expect(entity).toEqual({ shippingWeightGrams: 7, __typename: 'CartItem' });
  });

  it('keeps a single merge variable on the rewritten document', () => {
    const operation = parse(/* GraphQL */ `
      query Checkout1 {
        cart {
          id
        }
      }
    `).definitions[0] as OperationDefinitionNode;
    const built = buildBatchedMergeDocument(
      conflictSchema,
      entry,
      [
        {
          entityTypeName: 'CartItem',
          selectionSet: parseSelectionSet('{ shippingWeightGrams }'),
        },
        {
          entityTypeName: 'Variant',
          selectionSet: parseSelectionSet('{ shippingWeightGrams }'),
        },
      ],
      operation.name,
      operation,
    );
    const op = built!.document.definitions[0] as OperationDefinitionNode;
    expect(op.variableDefinitions?.map(def => def.variable.name.value)).toEqual([
      'representations',
    ]);
  });
});

describe('merged fetch over several merge fields', () => {
  type Row = Record<string, any>;
  interface Options {
    batch?: boolean;
    /** Loads products through `_entities` instead of `productsByIds`. */
    entities?: boolean;
    /** Error that the `scores` subgraph adds without a path. */
    error?: string;
    /** `Type.field:id` entries that throw, or a merge field name for the whole field. */
    fail?: readonly string[];
    /** Declares the merge fields as non-null lists. */
    nonNull?: boolean;
    /** Field that the `catalog` subgraph leaves out of its results. */
    omit?: '__typename' | 'id';
    reject?: boolean;
    synchronous?: boolean;
  }

  const byIds = (typeName: string, fieldName: string, extra: object = {}) => ({
    [typeName]: {
      selectionSet: '{ id }',
      fieldName,
      key: ({ id }: Row) => id,
      argsFromKeys: (ids: readonly string[]) => ({ ids }),
      ...extra,
    },
  });

  function createGateway(options: Options = {}) {
    const { batch, entities, error, fail = [], nonNull, omit, reject, synchronous } = options;
    const requests: { name: string; query: string; variables: Row | undefined }[] = [];
    const orFail = (coordinate: string, value: unknown) => {
      if (fail.includes(coordinate)) {
        throw new GraphQLError(`${coordinate} failed`);
      }
      return value;
    };
    const record = (name: string, executor: Executor): Executor => {
      const send = (request: ExecutionRequest) => {
        requests.push({ name, query: print(request.document), variables: request.variables });
        if (name === 'scores' && reject) {
          throw new Error('scores is down');
        }
        return executor(request);
      };
      if (error && name === 'scores') {
        return async request => ({
          ...((await send(request)) as ExecutionResult),
          errors: [new GraphQLError(error)],
        });
      }
      return synchronous ? send : async request => send(request);
    };
    const rowsByIds =
      (fieldName: string) =>
      (_root: unknown, { ids }: { ids: string[] }) =>
        orFail(
          fieldName,
          ids.map(id => (id === 'missing' ? null : { id })),
        );

    const bang = nonNull ? '!' : '';

    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          favorite: Product
          friends: [User]
        }
        type Product {
          id: ID!
          owner: User
        }
        type Store {
          id: ID!
        }
        type Query {
          user: User
          users: [User]
          noUser: User
          missingUser: User
          product: Product
          products: [Product]
          store: Store
        }
      `,
      resolvers: {
        Query: {
          user: () => ({ id: '1' }),
          users: () => [{ id: '1' }, null, { id: '2' }, { id: '1' }],
          noUser: () => null,
          missingUser: () => ({ id: 'missing' }),
          product: () => ({ id: '7' }),
          products: () => [{ id: '7' }, { id: '8' }],
          store: () => ({ id: '9' }),
        },
        User: {
          favorite: () => ({ id: '8' }),
          friends: () => [{ id: '2' }, { id: '3' }],
        },
        Product: { owner: () => ({ id: '3' }) },
      },
    });
    const catalogExecutor = createDefaultExecutor(catalog);
    const scores = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar _Any
        union _Entity = User | Product
        type User {
          id: ID!
          score: Int
          points(unit: String): String
        }
        type Product {
          id: ID!
          rank: Int
          price(currency: String): String
        }
        type Store {
          id: ID!
          rating: Int
        }
        type Query {
          _entities(representations: [_Any!]!): [_Entity]${bang}
          usersByIds(ids: [ID!]!): [User]${bang}
          productsByIds(ids: [ID!]!): [Product]${bang}
          storesByIds(ids: [ID!]!, region: String!): [Store]${bang}
        }
      `,
      resolvers: {
        Query: {
          _entities: (_root: unknown, { representations }: { representations: Row[] }) =>
            orFail('_entities', representations),
          usersByIds: rowsByIds('usersByIds'),
          productsByIds: rowsByIds('productsByIds'),
          storesByIds: rowsByIds('storesByIds'),
        },
        User: {
          score: ({ id }: Row) => orFail(`User.score:${id}`, Number(id) * 10),
          points: ({ id }: Row, { unit }: Row) => `${id}${unit ?? 'pt'}`,
        },
        Product: {
          rank: ({ id }: Row) => orFail(`Product.rank:${id}`, Number(id) * 100),
          price: ({ id }: Row, { currency }: Row) => `${id}${currency ?? 'USD'}`,
        },
        Store: { rating: ({ id }: Row) => Number(id) },
      },
    });
    const grades = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        input UserKey {
          id: ID!
          score: Int
        }
        type User {
          id: ID!
          grade: String
        }
        type Query {
          gradedUsers(keys: [UserKey!]!): [User]!
        }
      `,
      resolvers: {
        Query: {
          gradedUsers: (_root: unknown, { keys }: { keys: Row[] }) =>
            keys.map(({ id, score }) => ({ id, grade: `grade-${score}` })),
        },
      },
    });
    const subschemas: SubschemaConfig[] = [
      {
        schema: catalog,
        executor: request => {
          const result = catalogExecutor(request);
          return JSON.parse(
            JSON.stringify(result, (key, value) => (key === omit ? undefined : value)),
          );
        },
      },
      {
        schema: scores,
        batch,
        executor: record('scores', createDefaultExecutor(scores)),
        merge: {
          ...byIds('User', 'usersByIds'),
          ...(entities
            ? byIds('Product', '_entities', {
                key: ({ id }: Row) => ({ __typename: 'Product', id }),
                argsFromKeys: (representations: readonly Row[]) => ({ representations }),
              })
            : byIds('Product', 'productsByIds')),
          ...byIds('Store', 'storesByIds', {
            argsFromKeys: (ids: readonly string[]) => ({ ids, region: 'eu' }),
          }),
        },
      },
      {
        schema: grades,
        executor: record('grades', createDefaultExecutor(grades)),
        merge: byIds('User', 'gradedUsers', {
          fields: { grade: { selectionSet: '{ score }', computed: true } },
          key: ({ id, score }: Row) => ({ id, score }),
          argsFromKeys: (keys: readonly Row[]) => ({ keys }),
        }),
      },
    ];
    const schema = stitchSchemas({ subschemas });

    const settle = async (run: () => unknown) => {
      requests.length = 0;
      const { data, errors = [] } = (await run()) as ExecutionResult;
      return {
        data: JSON.parse(JSON.stringify(data)),
        errors: errors.map(error => `${error.message} @ ${error.path?.join('.')}`).sort(),
        requests: requests.slice(),
      };
    };
    return {
      schema,
      /** Runs the query on the direct executor and checks it against `execute`. */
      async run(query: string, variables: Row = {}) {
        const document = parse(query);
        const expected = await settle(() =>
          execute({ schema, document, variableValues: variables, contextValue: {} }),
        );
        const actual = await settle(() =>
          getBackboneExecutorBySchema(schema)({ document, variables, context: {} }),
        );
        expect({ data: actual.data, errors: actual.errors }).toEqual({
          data: expected.data,
          errors: expected.errors,
        });
        return actual;
      },
    };
  }

  const named = (requests: { name: string }[], name: string) =>
    requests.filter(request => request.name === name);

  it.each([
    ['asynchronous', {}],
    ['synchronous', { synchronous: true }],
    ['batching', { batch: true }],
  ])('sends one request for all merge fields with an %s executor', async (_name, options) => {
    const result = await createGateway(options).run('{ user { score } product { rank } }');
    expect(result.data).toEqual({ user: { score: 10 }, product: { rank: 700 } });
    expect(result.errors).toEqual([]);
    expect(result.requests).toHaveLength(1);
    expect(result.requests[0]!.query).toContain('usersByIds');
    expect(result.requests[0]!.query).toContain('productsByIds');
  });

  it('loads several entities per merge field and sends each key once', async () => {
    const result = await createGateway().run(
      '{ users { score friends { score } favorite { rank } } products { rank owner { score } } }',
    );
    const user = (score: number) => ({
      score,
      friends: [{ score: 20 }, { score: 30 }],
      favorite: { rank: 800 },
    });
    expect(result.data).toEqual({
      users: [user(10), null, user(20), user(10)],
      products: [
        { rank: 700, owner: { score: 30 } },
        { rank: 800, owner: { score: 30 } },
      ],
    });
    expect(result.requests).toHaveLength(1);
    const lists = Object.values(result.requests[0]!.variables!);
    expect(lists.map(ids => [...ids].sort()).sort()).toEqual([
      ['1', '2', '3'],
      ['7', '8'],
    ]);
  });

  it('sends only the merge fields that have entities to load', async () => {
    const result = await createGateway().run('{ noUser { score } product { rank } }');
    expect(result.data).toEqual({ noUser: null, product: { rank: 700 } });
    expect(result.requests.map(request => request.variables)).toEqual([{ ids: ['7'] }]);
    expect(result.requests[0]!.query).not.toContain('usersByIds');
  });

  it('keeps the other entities when a subgraph does not know one', async () => {
    const result = await createGateway().run('{ missingUser { id score } product { rank } }');
    expect(result.data).toEqual({
      missingUser: { id: 'missing', score: null },
      product: { rank: 700 },
    });
  });

  it('sends literal arguments and client variables', async () => {
    const result = await createGateway().run(
      /* GraphQL */ `
        query ($unit: String, $currency: String) {
          user {
            points(unit: $unit)
            literal: points(unit: "xp")
            score
          }
          product {
            price(currency: $currency)
          }
        }
      `,
      { unit: 'km', currency: 'EUR' },
    );
    expect(result.data).toEqual({
      user: { points: '1km', literal: '1xp', score: 10 },
      product: { price: '7EUR' },
    });
    expect(result.requests).toHaveLength(1);
  });

  it('loads a merge field that has more than one argument', async () => {
    const result = await createGateway().run(
      '{ user { score } product { rank } store { rating } }',
    );
    expect(result.data).toEqual({
      user: { score: 10 },
      product: { rank: 700 },
      store: { rating: 9 },
    });
    // `storesByIds` also needs a region, so its request cannot be prepared ahead.
    expect(result.requests).toHaveLength(2);
  });

  it('runs a later fetch that needs a field from the merged fetch', async () => {
    const result = await createGateway().run('{ user { grade } product { rank } }');
    expect(result.data).toEqual({ user: { grade: 'grade-10' }, product: { rank: 700 } });
    expect(named(result.requests, 'scores')).toHaveLength(1);
    expect(named(result.requests, 'grades')).toHaveLength(1);
  });

  it('reports a field error at its client path and keeps the other fields', async () => {
    const result = await createGateway({ fail: ['User.score:2'] }).run(
      '{ users { score } product { rank } }',
    );
    expect(result.data).toEqual({
      users: [{ score: 10 }, null, { score: null }, { score: 10 }],
      product: { rank: 700 },
    });
    expect(result.errors).toEqual(['User.score:2 failed @ users.2.score']);
    expect(result.requests).toHaveLength(1);
  });

  it('keeps the other merge field when one fails', async () => {
    const result = await createGateway({ fail: ['usersByIds'] }).run(
      '{ user { score } product { rank } }',
    );
    expect(result.data).toEqual({ user: { score: null }, product: { rank: 700 } });
    expect(result.errors).toEqual(['usersByIds failed @ user.score']);
    expect(result.requests).toHaveLength(1);
  });

  it('sends non-null merge fields apart, so one failure keeps the other data', async () => {
    const result = await createGateway({ fail: ['usersByIds'], nonNull: true }).run(
      '{ user { score } product { rank } }',
    );
    expect(result.data).toEqual({ user: { score: null }, product: { rank: 700 } });
    expect(result.errors).toEqual(['usersByIds failed @ user.score']);
    expect(result.requests).toHaveLength(2);
  });

  it('joins `_entities` with another merge field', async () => {
    const result = await createGateway({ entities: true }).run(
      '{ users { grade friends { score } } products { rank } }',
    );
    const user = (id: number) => ({
      grade: `grade-${id * 10}`,
      friends: [{ score: 20 }, { score: 30 }],
    });
    expect(result.data).toEqual({
      users: [user(1), null, user(2), user(1)],
      products: [{ rank: 700 }, { rank: 800 }],
    });
    expect(named(result.requests, 'scores')).toHaveLength(1);
    expect(result.requests[0]!.query).toContain('_entities');
    expect(result.requests[0]!.query).toContain('usersByIds');
  });

  it('keeps the other merge field when `_entities` fails', async () => {
    const result = await createGateway({ entities: true, fail: ['_entities'] }).run(
      '{ user { score } product { rank } }',
    );
    expect(result.data).toEqual({ user: { score: 10 }, product: { rank: null } });
    expect(result.errors).toEqual(['_entities failed @ product.rank']);
  });

  it('reports an error without a path once', async () => {
    const schema = createGateway({ error: 'slow down' }).schema;
    const result = await getBackboneExecutorBySchema(schema)({
      document: parse('{ user { score } product { rank } }'),
    });
    expect(result).toEqual({
      data: { user: { score: 10 }, product: { rank: 700 } },
      errors: [new GraphQLError('slow down')],
    });
  });

  it.each(['{ user { score } }', '{ users { score } product { rank } }'])(
    'reports the fields of %s when a subgraph leaves out the key',
    async query => {
      const result = await createGateway({ omit: 'id' }).run(query);
      expect(result.errors.length).toBeGreaterThan(0);
      expect(result.errors[0]).toContain('cannot be satisfied by the subschemas');
      expect(result.requests).toEqual([]);
    },
  );

  it('loads the fields when a subgraph leaves out `__typename`', async () => {
    const result = await createGateway({ omit: '__typename' }).run('{ users { score } }');
    expect(result.data).toEqual({ users: [{ score: 10 }, null, { score: 20 }, { score: 10 }] });
    expect(result.requests).toHaveLength(1);
  });

  it('reports a rejected request at every requested field', async () => {
    const result = await createGateway({ reject: true }).run('{ user { score } product { rank } }');
    expect(result.data).toEqual({ user: { score: null }, product: { rank: null } });
    expect(result.errors).toEqual(['scores is down @ product.rank', 'scores is down @ user.score']);
  });
});
