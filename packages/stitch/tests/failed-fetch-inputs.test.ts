import { execute, GraphQLError, parse } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getBackboneExecutorBySchema, stitchSchemas } from '@graphql-tools/stitch';
import { federationToStitchingSDL, stitchingDirectives } from '@graphql-tools/stitching-directives';
import type { ExecutionResult, Executor } from '@graphql-tools/utils';

type Ref = { __typename: string; id: string; email?: string };

/** Subgraph that fails, and how. */
let failing: string | undefined;
let failure: () => any;
let requests: string[] = [];
let mutations: string[] = [];

beforeEach(() => {
  failing = undefined;
  requests = [];
  mutations = [];
});

function subgraph(name: string, typeDefs: string, resolvers: Record<string, any>) {
  const schema = makeExecutableSchema({
    typeDefs: federationToStitchingSDL(typeDefs),
    resolvers: {
      _Entity: { __resolveType: (ref: Ref) => ref.__typename },
      ...resolvers,
      Query: {
        _entities: (_: unknown, args: { representations: Ref[] }) => args.representations,
        ...resolvers['Query'],
      },
    },
  });
  const executor = createDefaultExecutor(schema);
  return {
    schema,
    executor: (request => {
      requests.push(name);
      return Promise.resolve(failing === name ? failure() : executor(request));
    }) as Executor,
  };
}

const user = (id: string): Ref => ({ __typename: 'User', id });
const product = (id: string): Ref => ({ __typename: 'Product', id });
const mutation = (name: string, value: unknown) => () => {
  mutations.push(name);
  return value;
};

const catalog = subgraph(
  'catalog',
  /* GraphQL */ `
    type User @key(fields: "id") {
      id: ID!
    }
    type Product @key(fields: "id") {
      id: ID!
    }
    type Query {
      ping: String
      user: User
      users: [User]
      products: [Product]
    }
    type Mutation {
      update: User!
      last: String
    }
  `,
  {
    Query: {
      ping: () => 'pong',
      user: () => user('1'),
      users: () => [user('1'), user('2')],
      products: () => [product('1')],
    },
    Mutation: { update: mutation('update', user('1')), last: mutation('last', 'done') },
  },
);
const accounts = subgraph(
  'accounts',
  /* GraphQL */ `
    type User @key(fields: "id") {
      id: ID!
      email: String
      score: Int
      strict: Int!
    }
    type Query {
      accounts: String
    }
  `,
  { User: { email: ({ id }: Ref) => `${id}@mail`, score: () => 10, strict: () => 11 } },
);
const profiles = subgraph(
  'profiles',
  /* GraphQL */ `
    type User @key(fields: "email") {
      email: String
      bio: String
    }
    type Query {
      profiles: String
    }
  `,
  { User: { bio: ({ email }: Ref) => `bio of ${email}` } },
);
const greetings = subgraph(
  'greetings',
  /* GraphQL */ `
    type User @key(fields: "id") {
      id: ID!
      email: String @external
      greeting: String @requires(fields: "email")
      plain: Int
    }
    type Query {
      greetings: String
    }
  `,
  { User: { greeting: ({ email }: Ref) => `hello ${email}`, plain: () => 7 } },
);
const reviews = subgraph(
  'reviews',
  /* GraphQL */ `
    type User @key(fields: "id") {
      id: ID!
      reviewed: [Product]
    }
    type Product @key(fields: "id") {
      id: ID!
    }
    type Query {
      reviews: String
    }
  `,
  { User: { reviewed: () => [product('2')] } },
);
const inventory = subgraph(
  'inventory',
  /* GraphQL */ `
    type Product @key(fields: "id") {
      id: ID!
      stock: Int
    }
    type Query {
      inventory: String
    }
  `,
  { Product: { stock: () => 5 } },
);

const { stitchingDirectivesTransformer } = stitchingDirectives();
const schema = stitchSchemas({
  subschemaConfigTransforms: [stitchingDirectivesTransformer],
  subschemas: [catalog, accounts, profiles, greetings, reviews, inventory],
});

const failures = [
  {
    kind: 'rejected request',
    hasPath: true,
    fail: () => Promise.reject(new Error('down')),
  },
  {
    kind: 'response without data',
    /** The direct executor reports the errors of a response without a path. */
    hasPath: false,
    fail: () => ({ data: null, errors: [new GraphQLError('down')] }),
  },
];

describe.each([
  { route: 'execute', direct: false },
  { route: 'direct executor', direct: true },
])('fields that depend on a failed entity request: $route', ({ direct }) => {
  async function run(source: string) {
    const document = parse(source);
    requests = [];
    mutations = [];
    const result = (await (direct
      ? getBackboneExecutorBySchema(schema)({ document, variables: {}, context: {} })
      : execute({ schema, document, contextValue: {} }))) as ExecutionResult;
    return {
      data: JSON.parse(JSON.stringify(result.data)),
      errors: (result.errors ?? [])
        .map(({ message, path }) => `${message} at ${path?.join('.')}`)
        .sort(),
    };
  }

  describe.each(failures)('$kind', ({ fail, hasPath }) => {
    /**
     * `own` are the errors of the fields that the failed request asked for,
     * `dependent` those of the fields that needed them.
     */
    async function expectFailure(
      name: string,
      source: string,
      expected: { data: unknown; own?: string[]; dependent?: string[] },
    ) {
      failing = name;
      failure = fail;
      const { data, errors } = await run(source);
      const { own = [], dependent = [] } = expected;
      expect(data).toEqual(expected.data);
      if (!direct) {
        expect(errors).toEqual([...own, ...dependent].sort());
      } else if (hasPath) {
        // It can also report the key that Mesh added to the request.
        const added = errors.filter(error => /\.email$/.test(error) && !own.includes(error));
        expect(errors.filter(error => !added.includes(error))).toEqual(
          [...own, ...dependent].sort(),
        );
      } else {
        expect(errors.filter(error => error.startsWith('down'))).toEqual(
          ['down at undefined', ...dependent].sort(),
        );
      }
    }

    it('reports the error at the field whose key was not fetched', async () => {
      const source = '{ ping users { id bio } }';
      expect((await run(source)).data.users[1]).toEqual({ id: '2', bio: 'bio of 2@mail' });
      await expectFailure('accounts', source, {
        data: {
          ping: 'pong',
          users: [
            { id: '1', bio: null },
            { id: '2', bio: null },
          ],
        },
        dependent: ['down at users.0.bio', 'down at users.1.bio'],
      });
      expect(requests).toEqual(['catalog', 'accounts']);
    });

    it('reports one error per field when the key is selected too', async () => {
      await expectFailure('accounts', '{ user { id email score bio } }', {
        data: { user: { id: '1', email: null, score: null, bio: null } },
        own: ['down at user.email', 'down at user.score'],
        dependent: ['down at user.bio'],
      });
    });

    it('reports the error at the alias of the key', async () => {
      await expectFailure('accounts', '{ user { mail: email bio } }', {
        data: { user: { mail: null, bio: null } },
        own: ['down at user.mail'],
        dependent: ['down at user.bio'],
      });
    });

    it('does not request a field without the field that it requires', async () => {
      await expectFailure('accounts', '{ user { id greeting } }', {
        data: { user: { id: '1', greeting: null } },
        dependent: ['down at user.greeting'],
      });
      expect(requests).toEqual(['catalog', 'accounts']);
    });

    it('keeps the fields that were requested with it', async () => {
      const source = '{ user { id plain greeting } }';
      expect((await run(source)).data.user).toEqual({
        id: '1',
        plain: 7,
        greeting: 'hello 1@mail',
      });
      await expectFailure('accounts', source, {
        data: { user: { id: '1', plain: 7, greeting: null } },
        dependent: ['down at user.greeting'],
      });
    });

    it('keeps the fields that only gave the key', async () => {
      await expectFailure('profiles', '{ user { id score bio } }', {
        data: { user: { id: '1', score: 10, bio: null } },
        own: ['down at user.bio'],
      });
    });

    it('reports a failed prefetch once, and sends as many requests as before', async () => {
      const source = '{ products { id stock } user { reviewed { id stock } } }';
      await run(source);
      const healthy = requests.length;
      await expectFailure('inventory', source, {
        data: {
          products: [{ id: '1', stock: null }],
          user: { reviewed: [{ id: '2', stock: null }] },
        },
        own: ['down at products.0.stock', 'down at user.reviewed.0.stock'],
      });
      expect(requests).toHaveLength(healthy);
    });

    it('runs later mutations when the null stops at a nullable field', async () => {
      await expectFailure('accounts', 'mutation { update { id score } last }', {
        data: { update: { id: '1', score: null }, last: 'done' },
        own: ['down at update.score'],
      });
      expect(mutations).toEqual(['update', 'last']);
    });

    it('does not run later mutations when the null reaches data', async () => {
      await expectFailure('accounts', 'mutation { update { id strict } last }', {
        data: null,
        own: ['down at update.strict'],
      });
      expect(mutations).toEqual(['update']);
    });
  });
});
