import { parse } from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { getLoader } from '../src/getLoader.js';

describe('fallback loader cache', () => {
  const schema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        user: User
      }
      type User {
        id: ID
      }
    `,
  });
  const fieldNodes = [
    {
      kind: 'Field' as const,
      name: { kind: 'Name' as const, value: 'user' },
      selectionSet: {
        kind: 'SelectionSet' as const,
        selections: [{ kind: 'Field' as const, name: { kind: 'Name' as const, value: 'id' } }],
      },
    },
  ];

  function load(operation: ReturnType<typeof parse>['definitions'][number]) {
    return getLoader({
      schema,
      key: '1',
      fieldName: 'user',
      info: {
        fieldName: 'user',
        fieldNodes,
        returnType: schema.getQueryType()!.getFields().user!.type,
        operation,
        schema,
      },
    } as any);
  }

  it('reuses one loader for the same operation and isolates a later operation', () => {
    const first = parse('query First { user { id } }').definitions[0]!;
    const second = parse('query Second { user { id } }').definitions[0]!;
    const firstLoader = load(first);
    expect(load(first)).toBe(firstLoader);
    expect(load(second)).not.toBe(firstLoader);
  });

  it('keeps one fallback loader per schema inside the same operation', () => {
    const other = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          user: User
        }
        type User {
          id: ID
        }
      `,
    });
    const operation = parse('{ a { id } b { id } }').definitions[0]!;
    function loadSchema(target: typeof schema) {
      return getLoader({
        schema: target,
        key: '1',
        fieldName: 'user',
        info: {
          fieldName: 'user',
          fieldNodes,
          returnType: target.getQueryType()!.getFields().user!.type,
          operation,
          schema: target,
        },
      } as any);
    }
    const firstLoader = loadSchema(schema);
    expect(loadSchema(schema)).toBe(firstLoader);
    expect(loadSchema(other)).not.toBe(firstLoader);
  });
});
