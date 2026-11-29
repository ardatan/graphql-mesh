import {
  buildSchema,
  GraphQLError,
  parse,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
} from 'graphql';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { resolveExternalValue } from '../src/resolveExternalValue.js';

const schema = buildSchema(`
  interface Node { id: ID! }
  type Row implements Node { id: ID! }
  type Query { row: Row user: User }
  type User { bio: String name: String }
`);

function bioInfo(): GraphQLResolveInfo {
  const bioType = (schema.getType('User') as GraphQLObjectType).getFields().bio!.type;
  return {
    schema,
    returnType: bioType,
    path: {
      prev: { prev: undefined, key: 'user', typename: 'Query' },
      key: 'bio',
      typename: 'User',
    },
    fieldName: 'bio',
    fieldNodes: [],
    parentType: schema.getType('User'),
    fragments: {},
    rootValue: {},
    operation: {} as any,
    variableValues: {},
  } as unknown as GraphQLResolveInfo;
}

describe('composite completion', () => {
  for (const abstract of [false, true]) {
    it(`classifies a synchronous ${abstract ? 'abstract' : 'concrete'} object once`, () => {
      let thenReads = 0;
      const input = {
        id: '1',
        __typename: 'Row',
        get then() {
          thenReads++;
          return undefined;
        },
      };
      const type = schema.getType(abstract ? 'Node' : 'Row')!;
      const info = { schema, returnType: type } as GraphQLResolveInfo;
      const result = resolveExternalValue(input, [], schema, undefined, info, undefined, true);
      expect(thenReads).toBe(1);
      expect(result).toBe(input);
    });
  }

  it('returns null for an abstract type with an unknown __typename', () => {
    const type = schema.getType('Node')!;
    const info = { schema, returnType: type } as GraphQLResolveInfo;
    expect(
      resolveExternalValue({ __typename: 'Unknown' }, [], schema, undefined, info, undefined, true),
    ).toBeNull();
  });

  it('does not consume a sibling located error when resolving a null field', () => {
    const info = bioInfo();
    const bioType = info.returnType;
    const siblingError = new GraphQLError('name failed', {
      path: ['user', 'name'],
    });
    const result = resolveExternalValue(
      null,
      [siblingError],
      schema,
      undefined,
      info,
      bioType,
      true,
    );
    // Legitimate null must stay null — sibling path error is not consumed.
    expect(result).toBeNull();
  });

  it('flushes multiple genuinely unpathed errors on a single null leaf', () => {
    const info = bioInfo();
    const bioType = info.returnType;
    const a = new GraphQLError('unpathed-a');
    const b = new GraphQLError('unpathed-b', { extensions: { code: 'B' } });
    const result = resolveExternalValue(null, [a, b], schema, undefined, info, bioType, true);
    expect(result).toBeInstanceOf(AggregateError);
    const errors = [...(result as AggregateError).errors];
    expect(errors).toHaveLength(2);
    expect(errors.map(e => (e as Error).message).sort()).toEqual(['unpathed-a', 'unpathed-b']);
    expect(
      (errors.find(e => (e as Error).message === 'unpathed-b') as GraphQLError).extensions?.code,
    ).toBe('B');
  });

  it('flushes genuinely unpathed leftovers alongside a matching pathed error', () => {
    const info = bioInfo();
    const bioType = info.returnType;
    const pathed = new GraphQLError('pathed-bio', {
      path: ['user', 'bio'],
      extensions: { code: 'PATHED' },
    });
    const unpathed = new GraphQLError('unpathed-extra', {
      extensions: { code: 'UNPATHED' },
    });
    const result = resolveExternalValue(
      null,
      [pathed, unpathed],
      schema,
      undefined,
      info,
      bioType,
      true,
    );
    expect(result).toBeInstanceOf(AggregateError);
    const errors = [...(result as AggregateError).errors] as GraphQLError[];
    expect(errors).toHaveLength(2);
    expect(errors.map(e => e.message).sort()).toEqual(['pathed-bio', 'unpathed-extra']);
    expect(errors.find(e => e.message === 'pathed-bio')!.extensions?.code).toBe('PATHED');
    expect(errors.find(e => e.message === 'unpathed-extra')!.extensions?.code).toBe('UNPATHED');
  });
});

describe('unpathed error AggregateError — execution (tools executor)', () => {
  it('exposes each genuinely unpathed error message and extensions in the response', async () => {
    const a = new GraphQLError('unpathed-a', { extensions: { code: 'A' } });
    const b = new GraphQLError('unpathed-b', { extensions: { code: 'B' } });
    const execSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          bio: String
        }
      `,
      resolvers: {
        Query: {
          bio: (_root, _args, _ctx, info) =>
            resolveExternalValue(null, [a, b], execSchema, undefined, info, info.returnType, true),
        },
      },
    });

    const result = (await normalizedExecutor({
      schema: execSchema,
      document: parse('{ bio }'),
    })) as { data?: { bio: string | null }; errors?: GraphQLError[] };

    expect(result.data).toEqual({ bio: null });
    expect(result.errors).toHaveLength(2);
    const byMessage = Object.fromEntries(result.errors!.map(e => [e.message, e]));
    expect(byMessage['unpathed-a']?.extensions?.code).toBe('A');
    expect(byMessage['unpathed-b']?.extensions?.code).toBe('B');
    expect(byMessage['unpathed-a']?.path).toEqual(['bio']);
    expect(byMessage['unpathed-b']?.path).toEqual(['bio']);
  });

  it('exposes mixed pathed + unpathed messages and extensions when only one null leaf exists', async () => {
    const pathed = new GraphQLError('pathed-bio', {
      path: ['bio'],
      extensions: { code: 'PATHED' },
    });
    const unpathed = new GraphQLError('unpathed-extra', {
      extensions: { code: 'UNPATHED' },
    });
    const execSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          bio: String
        }
      `,
      resolvers: {
        Query: {
          bio: (_root, _args, _ctx, info) =>
            resolveExternalValue(
              null,
              [pathed, unpathed],
              execSchema,
              undefined,
              info,
              info.returnType,
              true,
            ),
        },
      },
    });

    const result = (await normalizedExecutor({
      schema: execSchema,
      document: parse('{ bio }'),
    })) as { data?: { bio: string | null }; errors?: GraphQLError[] };

    expect(result.data).toEqual({ bio: null });
    expect(result.errors).toHaveLength(2);
    const byMessage = Object.fromEntries(result.errors!.map(e => [e.message, e]));
    expect(byMessage['pathed-bio']?.extensions?.code).toBe('PATHED');
    expect(byMessage['unpathed-extra']?.extensions?.code).toBe('UNPATHED');
    expect(byMessage['pathed-bio']?.path).toEqual(['bio']);
    expect(byMessage['unpathed-extra']?.path).toEqual(['bio']);
  });
});
