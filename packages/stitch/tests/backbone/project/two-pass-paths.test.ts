import { GraphQLError, GraphQLScalarType, Kind, parse } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionResult, Executor } from '@graphql-tools/utils';
import { getBackboneExecutorBySchema } from '../../../src/backbone/index';
import { stitchSchemas } from '../../../src/stitchSchemas';

async function exec(
  executor: ReturnType<typeof getBackboneExecutorBySchema>,
  request: Parameters<typeof executor>[0],
): Promise<ExecutionResult> {
  return (await executor(request)) as ExecutionResult;
}

/** Subgraph executor that returns a fixed payload (skips subgraph GraphQL completion). */
function fixedDataExecutor(data: Record<string, unknown>): Executor {
  return (async () => ({ data })) as Executor;
}

describe('projection two-pass path tracking', () => {
  it('reports non-null miss error paths without duplicating errors', async () => {
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          email: String!
        }
        type Query {
          user: User
        }
      `,
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          // Incomplete object: email selected and non-null, but missing in payload.
          executor: fixedDataExecutor({ user: { id: '1' } }),
        },
      ],
    });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(/* GraphQL */ `
        {
          user {
            id
            email
          }
        }
      `),
      context: {},
    });
    expect(result.data).toEqual({ user: null });
    expect(result.errors).toHaveLength(1);
    expect(result.errors![0]!.message).toBe(
      'Cannot return null for non-nullable field User.email.',
    );
    expect(result.errors![0]!.path).toEqual(['user', 'email']);
  });

  it('keeps nested list indices on error paths', async () => {
    const boom = new GraphQLScalarType({
      name: 'Boom',
      serialize(value: unknown) {
        if (value === 'bad') {
          throw new TypeError('boom');
        }
        return value;
      },
      parseValue: v => v,
      parseLiteral(ast) {
        return ast.kind === Kind.STRING ? ast.value : null;
      },
    });
    const schema = stitchSchemas({
      typeDefs: /* GraphQL */ `
        scalar Boom
        type Item {
          id: ID!
          label: Boom
        }
        type Query {
          items: [Item]!
        }
      `,
      resolvers: {
        Boom: boom,
        Query: {
          items: () => [
            { id: '0', label: 'ok' },
            { id: '1', label: 'bad' },
            { id: '2', label: 'ok' },
          ],
        },
      },
    });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(/* GraphQL */ `
        {
          items {
            id
            label
          }
        }
      `),
      context: {},
    });
    expect(result.errors).toHaveLength(1);
    expect(result.errors![0]!.path).toEqual(['items', 1, 'label']);
    expect(result.data).toEqual({
      items: [
        { id: '0', label: 'ok' },
        { id: '1', label: null },
        { id: '2', label: 'ok' },
      ],
    });
  });

  it('reports abstract-type non-null miss at the concrete path', async () => {
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
        }
        type User implements Node {
          id: ID!
          email: String!
        }
        type Query {
          node: Node
        }
      `,
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          executor: fixedDataExecutor({
            node: { id: 'u1', __typename: 'User' },
          }),
        },
      ],
    });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(/* GraphQL */ `
        {
          node {
            id
            ... on User {
              email
            }
          }
        }
      `),
      context: {},
    });
    expect(result.data).toEqual({ node: null });
    expect(result.errors).toHaveLength(1);
    expect(result.errors![0]!.message).toBe(
      'Cannot return null for non-nullable field User.email.',
    );
    expect(result.errors![0]!.path).toEqual(['node', 'email']);
  });

  it('bubbles nested non-null nulls to the nearest nullable parent', async () => {
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          bio: String!
        }
        type User {
          id: ID!
          profile: Profile!
        }
        type Query {
          user: User
        }
      `,
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          executor: fixedDataExecutor({ user: { id: '1', profile: {} } }),
        },
      ],
    });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(/* GraphQL */ `
        {
          user {
            id
            profile {
              bio
            }
          }
        }
      `),
      context: {},
    });
    expect(result.data).toEqual({ user: null });
    expect(result.errors).toHaveLength(1);
    expect(result.errors![0]!.path).toEqual(['user', 'profile', 'bio']);
    expect(result.errors![0]!.message).toBe(
      'Cannot return null for non-nullable field Profile.bio.',
    );
  });

  it('does not double-push when an upstream error already explains the miss', async () => {
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          email: String!
        }
        type Query {
          user: User
        }
      `,
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          executor: (async () => ({
            data: { user: { id: '1' } },
            errors: [
              new GraphQLError('upstream', {
                path: ['user', 'email'],
              }),
            ],
          })) as Executor,
        },
      ],
    });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(/* GraphQL */ `
        {
          user {
            id
            email
          }
        }
      `),
      context: {},
    });
    expect(result.data).toEqual({ user: null });
    const emailMisses = (result.errors ?? []).filter(e =>
      e.message.includes('Cannot return null for non-nullable field User.email'),
    );
    expect(emailMisses).toHaveLength(0);
    expect(result.errors?.some(e => e.message === 'upstream')).toBe(true);
  });

  it('happy path returns plain projected objects (gateway #2816 fast properties)', async () => {
    const schema = stitchSchemas({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          email: String
        }
        type Query {
          user: User
        }
      `,
      resolvers: {
        Query: {
          user: () => ({ id: '1', email: 'a@b.c' }),
        },
      },
    });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(/* GraphQL */ `
        {
          user {
            id
            email
          }
        }
      `),
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ user: { id: '1', email: 'a@b.c' } });
    // Plain `{}` (not Object.create(null)) so V8 can use fast properties.
    expect(Object.getPrototypeOf(result.data)).toBe(Object.prototype);
    expect(Object.getPrototypeOf((result.data as any).user)).toBe(Object.prototype);
  });

  it('passes the response path to a function field on each list item', async () => {
    const calls: Array<string | number | undefined> = [];
    const schema = stitchSchemas({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
          label: String
        }
        type Query {
          items: [Item]
        }
      `,
      resolvers: {
        Query: {
          items: () => [
            {
              id: '0',
              label(
                _args: unknown,
                _ctx: unknown,
                info: { path?: { key?: string | number; prev?: { key?: string | number } } },
              ) {
                calls.push(info.path?.key);
                return `item-${info.path?.prev?.key ?? 'missing'}`;
              },
            },
            {
              id: '1',
              label(
                _args: unknown,
                _ctx: unknown,
                info: { path?: { key?: string | number; prev?: { key?: string | number } } },
              ) {
                calls.push(info.path?.key);
                return `item-${info.path?.prev?.key ?? 'missing'}`;
              },
            },
          ],
        },
      },
    });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(/* GraphQL */ `
        {
          items {
            id
            label
          }
        }
      `),
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      items: [
        { id: '0', label: 'item-0' },
        { id: '1', label: 'item-1' },
      ],
    });
    expect(calls).toEqual(['label', 'label']);
  });

  it('passes the response path to resolveType', async () => {
    const seen: Array<string | number | undefined> = [];
    const schema = stitchSchemas({
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
        }
        type User implements Node {
          id: ID!
          name: String
        }
        type Query {
          node: Node
        }
      `,
      resolvers: {
        Node: {
          __resolveType(
            _value: unknown,
            _ctx: unknown,
            info: { path?: { key?: string | number } },
          ) {
            seen.push(info.path?.key);
            return 'User';
          },
        },
        Query: {
          node: () => ({ id: 'u1', name: 'Ada' }),
        },
      },
    });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(/* GraphQL */ `
        {
          node {
            id
            ... on User {
              name
            }
          }
        }
      `),
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ node: { id: 'u1', name: 'Ada' } });
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every(key => key === 'node')).toBe(true);
  });

  it('wire path drops unselected __typename and ExternalObject symbols', async () => {
    const remote = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          email: String
        }
        type Query {
          user: User
        }
      `,
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: remote,
          executor: fixedDataExecutor({
            user: { __typename: 'User', id: '1', email: 'a@b.c', secret: 'x' },
          }),
        },
      ],
    });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(/* GraphQL */ `
        {
          user {
            id
            email
          }
        }
      `),
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ user: { id: '1', email: 'a@b.c' } });
    expect((result.data as any).user.__typename).toBeUndefined();
    expect(Object.getOwnPropertySymbols((result.data as any).user)).toEqual([]);
  });
});
