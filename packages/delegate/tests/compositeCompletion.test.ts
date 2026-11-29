import {
  buildSchema,
  GraphQLError,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
} from 'graphql';
import { resolveExternalValue } from '../src/resolveExternalValue.js';

const schema = buildSchema(`
  interface Node { id: ID! }
  type Row implements Node { id: ID! }
  type Query { row: Row user: User }
  type User { bio: String name: String }
`);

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
    const bioType = (schema.getType('User') as GraphQLObjectType).getFields().bio!.type;
    const bioInfo = {
      schema,
      returnType: bioType,
      path: { prev: { prev: undefined, key: 'user', typename: 'Query' }, key: 'bio', typename: 'User' },
      fieldName: 'bio',
      fieldNodes: [],
      parentType: schema.getType('User'),
      fragments: {},
      rootValue: {},
      operation: {} as any,
      variableValues: {},
    } as GraphQLResolveInfo;
    const siblingError = new GraphQLError('name failed', {
      path: ['user', 'name'],
    });
    const result = resolveExternalValue(null, [siblingError], schema, undefined, bioInfo, bioType, true);
    // Legitimate null must stay null — sibling path error is not consumed.
    expect(result).toBeNull();
  });

  it('flushes multiple genuinely unpathed errors on a single null leaf', () => {
    const bioType = (schema.getType('User') as GraphQLObjectType).getFields().bio!.type;
    const bioInfo = {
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
    } as GraphQLResolveInfo;
    const a = new GraphQLError('unpathed-a');
    const b = new GraphQLError('unpathed-b', { extensions: { code: 'B' } });
    const result = resolveExternalValue(null, [a, b], schema, undefined, bioInfo, bioType, true);
    expect(result).toBeInstanceOf(AggregateError);
    const errors = [...(result as AggregateError).errors];
    expect(errors).toHaveLength(2);
    expect(errors.map(e => (e as Error).message).sort()).toEqual(['unpathed-a', 'unpathed-b']);
    expect((errors[1] as GraphQLError).extensions?.code).toBe('B');
  });
});
