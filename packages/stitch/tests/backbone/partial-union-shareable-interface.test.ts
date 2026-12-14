import { parse, print, validate } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { getBackboneExecutorBySchema } from '../../src/backbone/index.js';
import { stitchSchemas } from '../../src/stitchSchemas.js';

async function exec(
  executor: ReturnType<typeof getBackboneExecutorBySchema>,
  request: Parameters<typeof executor>[0],
): Promise<ExecutionResult> {
  return (await executor(request)) as ExecutionResult;
}

/**
 * Multi-candidate shareable Parent.actions with a gateway-only interface over
 * the partial union. Exclusive members reached via that interface must stay
 * typename-only (inline fragments and named spreads).
 */
describe('shareable partial-union gateway-only interface', () => {
  function buildSchema(onSubgraphExecute?: (name: string, request: ExecutionRequest) => void) {
    const schemaA = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Parent {
          id: ID!
          actions: [Action!]!
        }
        union Action = Common | OnlyA
        type Common {
          id: ID!
          label: String
          tag: String
        }
        type OnlyA {
          id: ID!
          a: String
          tag: String
        }
        type Query {
          parent(id: ID!): Parent
          parentById(id: ID!): Parent
        }
      `,
      resolvers: {
        Action: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? null,
        },
        Query: {
          parent: () => ({
            id: '1',
            actions: [
              { __typename: 'Common', id: 'c', label: 'shared', tag: 'common-tag' },
              { __typename: 'OnlyA', id: 'a', a: 'secret-a', tag: 'only-a-tag' },
            ],
          }),
          parentById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
      },
      resolverValidationOptions: { requireResolversForResolveType: 'ignore' },
    });
    const schemaB = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Parent {
          id: ID!
          actions: [Action!]!
        }
        union Action = Common | OnlyB
        type Common {
          id: ID!
          label: String
          tag: String
        }
        type OnlyB {
          id: ID!
          b: String
          tag: String
        }
        type Query {
          parentById(id: ID!): Parent
        }
      `,
      resolvers: {
        Action: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? null,
        },
        Query: {
          parentById: (_: unknown, { id }: { id: string }) => ({
            id,
            actions: [
              { __typename: 'Common', id: 'c', label: 'shared', tag: 'common-tag' },
              { __typename: 'OnlyB', id: 'b', b: 'secret-b', tag: 'only-b-tag' },
            ],
          }),
        },
      },
      resolverValidationOptions: { requireResolversForResolveType: 'ignore' },
    });

    const wrap = (name: string, schema: typeof schemaA) => {
      const base = createDefaultExecutor(schema);
      return (request: ExecutionRequest) => {
        onSubgraphExecute?.(name, request);
        return base(request);
      };
    };

    return stitchSchemas({
      subschemas: [
        {
          name: 'a',
          schema: schemaA,
          executor: wrap('a', schemaA),
          merge: {
            Parent: {
              selectionSet: '{ id }',
              fieldName: 'parentById',
              key: ({ id }: { id: string }) => id,
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
        {
          name: 'b',
          schema: schemaB,
          executor: wrap('b', schemaB),
          merge: {
            Parent: {
              selectionSet: '{ id }',
              fieldName: 'parentById',
              key: ({ id }: { id: string }) => id,
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
      ],
      typeDefs: /* GraphQL */ `
        interface Tagged {
          tag: String
        }
        extend type Common implements Tagged
        extend type OnlyA implements Tagged
        extend type OnlyB implements Tagged
      `,
      resolverValidationOptions: { requireResolversForResolveType: 'ignore' },
    });
  }

  it('omits exclusive member fields for gateway-only interface inline fragments', async () => {
    const subgraphQueries: string[] = [];
    const schema = buildSchema((_name, request) => {
      subgraphQueries.push(print(request.document));
    });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(/* GraphQL */ `
        {
          parent(id: "1") {
            id
            actions {
              ... on Tagged {
                tag
              }
            }
          }
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      parent: {
        id: '1',
        actions: [
          { tag: 'common-tag' },
          // OnlyA is exclusive on the shareable path: intersection-null
          { tag: null },
        ],
      },
    });
    const joined = subgraphQueries.join('\n');
    expect(joined).toMatch(/\.\.\. on Common \{\s*tag\s*\}/);
    // Exclusive OnlyA arm is typename-only (no tag selection).
    expect(joined).toMatch(/\.\.\. on OnlyA \{\s*__typename\s*\}/);
    expect(joined).not.toMatch(/\.\.\. on OnlyA \{[^}]*\btag\b/);
  });

  it('omits exclusive member fields for gateway-only interface named spreads', async () => {
    const subgraphQueries: string[] = [];
    const schema = buildSchema((_name, request) => {
      subgraphQueries.push(print(request.document));
    });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(/* GraphQL */ `
        {
          parent(id: "1") {
            id
            actions {
              ...TaggedFields
            }
          }
        }
        fragment TaggedFields on Tagged {
          tag
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      parent: {
        id: '1',
        actions: [{ tag: 'common-tag' }, { tag: null }],
      },
    });
    const joined = subgraphQueries.join('\n');
    expect(joined).toMatch(/\.\.\. on Common \{\s*tag\s*\}/);
    expect(joined).toMatch(/\.\.\. on OnlyA \{\s*__typename\s*\}/);
    expect(joined).not.toMatch(/\.\.\. on OnlyA \{[^}]*\btag\b/);
  });

  it('flattens gateway-only interface named spreads nested under a union arm', async () => {
    // ... on Action { ...TaggedFields } must not throw when Tagged is absent
    // from the subgraph (getPossibleTypes(undefined)); local tag still returns.
    const subgraphQueries: string[] = [];
    const schema = buildSchema((_name, request) => {
      subgraphQueries.push(print(request.document));
    });
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document: parse(/* GraphQL */ `
        {
          parent(id: "1") {
            id
            actions {
              ... on Action {
                ...TaggedFields
              }
            }
          }
        }
        fragment TaggedFields on Tagged {
          tag
        }
      `),
    });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      parent: {
        id: '1',
        actions: [{ tag: 'common-tag' }, { tag: null }],
      },
    });
    const joined = subgraphQueries.join('\n');
    expect(joined).toMatch(/\.\.\. on Common \{\s*tag\s*\}/);
    expect(joined).toMatch(/\.\.\. on OnlyA \{\s*__typename\s*\}/);
  });

  it('preserves independently gated Common occurrences as OR scopes', async () => {
    const subgraphQueries: string[] = [];
    const schema = buildSchema((_name, request) => {
      subgraphQueries.push(print(request.document));
    });
    const executor = getBackboneExecutorBySchema(schema);
    const document = parse(/* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        parent(id: "1") {
          id
          actions {
            ... on Tagged {
              ... on Common @include(if: $a) {
                tag
              }
              ... on Common @include(if: $b) {
                tag
              }
            }
          }
        }
      }
    `);
    expect(validate(schema, document)).toEqual([]);

    const either = await exec(executor, {
      document,
      variables: { a: true, b: false },
    });
    expect(either.errors).toBeUndefined();
    expect(either.data).toEqual({
      parent: {
        id: '1',
        actions: [{ tag: 'common-tag' }, {}],
      },
    });

    subgraphQueries.length = 0;
    const neither = await exec(executor, {
      document,
      variables: { a: false, b: false },
    });
    expect(neither.errors).toBeUndefined();
    expect(neither.data).toEqual({
      parent: {
        id: '1',
        actions: [{}, {}],
      },
    });
    const joined = subgraphQueries.join('\n');
    // Gated scopes must remain — unconditional `tag` would over-fetch when
    // both $a and $b are false.
    expect(joined).toMatch(/@include\(if:\s*\$a\)/);
    expect(joined).toMatch(/@include\(if:\s*\$b\)/);
    expect(joined).not.toMatch(/\.\.\. on Common \{\s*tag\s*\}/);
  });

  it('does not apply exclusive named-spread fields when flattening onto Common', async () => {
    // Common owns both `a` and `c`. An OnlyA named spread under Tagged must not
    // contribute `label: a` onto the Common arm (would overwrite `label: c`).
    const schemaA = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Parent {
          id: ID!
          actions: [Action!]!
        }
        union Action = Common | OnlyA
        type Common {
          id: ID!
          a: String
          c: String
        }
        type OnlyA {
          id: ID!
          a: String
        }
        type Query {
          parent(id: ID!): Parent
          parentById(id: ID!): Parent
        }
      `,
      resolvers: {
        Action: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? null,
        },
        Query: {
          parent: () => ({
            id: '1',
            actions: [
              { __typename: 'Common', id: 'c', a: 'common-a', c: 'common-c' },
              { __typename: 'OnlyA', id: 'a', a: 'only-a' },
            ],
          }),
          parentById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
      },
      resolverValidationOptions: { requireResolversForResolveType: 'ignore' },
    });
    const schemaB = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Parent {
          id: ID!
          actions: [Action!]!
        }
        union Action = Common | OnlyB
        type Common {
          id: ID!
          a: String
          c: String
        }
        type OnlyB {
          id: ID!
          b: String
        }
        type Query {
          parentById(id: ID!): Parent
        }
      `,
      resolvers: {
        Action: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? null,
        },
        Query: {
          parentById: (_: unknown, { id }: { id: string }) => ({
            id,
            actions: [
              { __typename: 'Common', id: 'c', a: 'common-a', c: 'common-c' },
              { __typename: 'OnlyB', id: 'b', b: 'only-b' },
            ],
          }),
        },
      },
      resolverValidationOptions: { requireResolversForResolveType: 'ignore' },
    });
    const wrap = (name: string, schema: typeof schemaA) => {
      const base = createDefaultExecutor(schema);
      return async (request: ExecutionRequest) => base(request);
    };
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'A',
          schema: schemaA,
          executor: wrap('A', schemaA),
          merge: {
            Parent: {
              selectionSet: '{ id }',
              fieldName: 'parentById',
              key: ({ id }: { id: string }) => id,
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
        {
          name: 'B',
          schema: schemaB,
          executor: wrap('B', schemaB),
          merge: {
            Parent: {
              selectionSet: '{ id }',
              fieldName: 'parentById',
              key: ({ id }: { id: string }) => id,
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
      ],
      typeDefs: /* GraphQL */ `
        interface Tagged {
          label: String
        }
        extend type Common implements Tagged {
          label: String
        }
        extend type OnlyA implements Tagged {
          label: String
        }
        extend type OnlyB implements Tagged {
          label: String
        }
      `,
      resolvers: {
        Common: {
          label: (obj: { c?: string }) => obj.c ?? null,
        },
        OnlyA: {
          label: (obj: { a?: string }) => obj.a ?? null,
        },
        OnlyB: {
          label: () => null,
        },
      },
      resolverValidationOptions: { requireResolversForResolveType: 'ignore' },
    });

    const document = parse(/* GraphQL */ `
      {
        parent(id: "1") {
          id
          actions {
            ... on Tagged {
              ... on Common {
                label: c
              }
              ...OnlyAFields
            }
          }
        }
      }
      fragment OnlyAFields on OnlyA {
        label: a
      }
    `);
    expect(validate(schema, document)).toEqual([]);
    const result = await exec(getBackboneExecutorBySchema(schema), { document });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      parent: {
        id: '1',
        actions: [
          { label: 'common-c' },
          // Exclusive OnlyA: intersection-null for shareable path
          { label: null },
        ],
      },
    });
  });
});

/**
 * Nested union conditions under a shareable partial parent union: subgraphs
 * may define partial member lists for the condition union (A: Other=OnlyA,
 * B: Other=Common) while the gateway merges both. Expansion must use the
 * gateway union so Common.tag is kept.
 */
describe('shareable partial-union nested union condition', () => {
  function buildSchema(onSubgraphExecute?: (name: string, request: ExecutionRequest) => void) {
    const schemaA = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Parent {
          id: ID!
          actions: [Action!]!
        }
        union Action = Common | OnlyA
        union Other = OnlyA
        type Common {
          id: ID!
          tag: String
        }
        type OnlyA {
          id: ID!
          tag: String
        }
        type Query {
          parent(id: ID!): Parent
          parentById(id: ID!): Parent
        }
      `,
      resolvers: {
        Action: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? null,
        },
        Other: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? null,
        },
        Query: {
          parent: () => ({
            id: '1',
            actions: [
              { __typename: 'Common', id: 'c', tag: 'common-tag' },
              { __typename: 'OnlyA', id: 'a', tag: 'only-a-tag' },
            ],
          }),
          parentById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
      },
      resolverValidationOptions: { requireResolversForResolveType: 'ignore' },
    });
    const schemaB = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Parent {
          id: ID!
          actions: [Action!]!
        }
        union Action = Common | OnlyB
        union Other = Common
        type Common {
          id: ID!
          tag: String
        }
        type OnlyB {
          id: ID!
          tag: String
        }
        type Query {
          parentById(id: ID!): Parent
        }
      `,
      resolvers: {
        Action: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? null,
        },
        Other: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? null,
        },
        Query: {
          parentById: (_: unknown, { id }: { id: string }) => ({
            id,
            actions: [
              { __typename: 'Common', id: 'c', tag: 'common-tag' },
              { __typename: 'OnlyB', id: 'b', tag: 'only-b-tag' },
            ],
          }),
        },
      },
      resolverValidationOptions: { requireResolversForResolveType: 'ignore' },
    });

    const wrap = (name: string, schema: typeof schemaA) => {
      const base = createDefaultExecutor(schema);
      return (request: ExecutionRequest) => {
        onSubgraphExecute?.(name, request);
        return base(request);
      };
    };

    return stitchSchemas({
      subschemas: [
        {
          name: 'a',
          schema: schemaA,
          executor: wrap('a', schemaA),
          merge: {
            Parent: {
              selectionSet: '{ id }',
              fieldName: 'parentById',
              key: ({ id }: { id: string }) => id,
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
        {
          name: 'b',
          schema: schemaB,
          executor: wrap('b', schemaB),
          merge: {
            Parent: {
              selectionSet: '{ id }',
              fieldName: 'parentById',
              key: ({ id }: { id: string }) => id,
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
      ],
      resolverValidationOptions: { requireResolversForResolveType: 'ignore' },
    });
  }

  it('keeps intersection fields via gateway nested-union inline fragments', async () => {
    const subgraphQueries: string[] = [];
    const schema = buildSchema((_name, request) => {
      subgraphQueries.push(print(request.document));
    });
    const document = parse(/* GraphQL */ `
      {
        parent(id: "1") {
          id
          actions {
            ... on Other {
              ... on Common {
                tag
              }
              ... on OnlyA {
                tag
              }
            }
          }
        }
      }
    `);
    expect(validate(schema, document)).toEqual([]);
    const result = await exec(getBackboneExecutorBySchema(schema), { document });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      parent: {
        id: '1',
        actions: [{ tag: 'common-tag' }, { tag: null }],
      },
    });
    const joined = subgraphQueries.join('\n');
    expect(joined).toMatch(/\.\.\. on Common \{\s*tag\s*\}/);
    expect(joined).toMatch(/\.\.\. on OnlyA \{\s*__typename\s*\}/);
  });

  it('keeps intersection fields via gateway nested-union named spreads', async () => {
    const subgraphQueries: string[] = [];
    const schema = buildSchema((_name, request) => {
      subgraphQueries.push(print(request.document));
    });
    const document = parse(/* GraphQL */ `
      {
        parent(id: "1") {
          id
          actions {
            ...OtherFields
          }
        }
      }
      fragment OtherFields on Other {
        ... on Common {
          tag
        }
        ... on OnlyA {
          tag
        }
      }
    `);
    expect(validate(schema, document)).toEqual([]);
    const result = await exec(getBackboneExecutorBySchema(schema), { document });

    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      parent: {
        id: '1',
        actions: [{ tag: 'common-tag' }, { tag: null }],
      },
    });
    const joined = subgraphQueries.join('\n');
    expect(joined).toMatch(/\.\.\. on Common \{\s*tag\s*\}/);
    expect(joined).toMatch(/\.\.\. on OnlyA \{\s*__typename\s*\}/);
  });
});

/**
 * requiredSelectionSet deps under a shareable partial-union path must keep
 * exclusive member fields (OnlyA.tag) for the dependent node even when the
 * client also selects that exclusive field (client still intersection-null).
 */
describe('shareable partial-union requiredSelectionSet exclusive dep', () => {
  function buildAuthorSchema(
    onSubgraphExecute?: (name: string, request: ExecutionRequest) => void,
    requiredSelectionSet = '{ action { ... on OnlyA { tag } } }',
  ) {
    const authorsSeen: Array<{ ids: string[] }> = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID]): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[] }) => {
            authorsSeen.push(args);
            return args.ids.map(id => ({ id, name: `A${id}` }));
          },
        },
      },
    });
    const schemaA = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Parent {
          id: ID!
          action: Action!
        }
        union Action = Common | OnlyA
        type Common {
          id: ID!
          tag: String
        }
        type OnlyA {
          id: ID!
          tag: String
        }
        type Query {
          parent(id: ID!): Parent
          parentById(id: ID!): Parent
        }
      `,
      resolvers: {
        Action: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? null,
        },
        Query: {
          parent: () => ({
            id: '1',
            action: { __typename: 'OnlyA', id: 'a', tag: '7' },
          }),
          parentById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
      },
      resolverValidationOptions: { requireResolversForResolveType: 'ignore' },
    });
    const schemaB = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Parent {
          id: ID!
          action: Action!
        }
        union Action = Common | OnlyB
        type Common {
          id: ID!
          tag: String
        }
        type OnlyB {
          id: ID!
          tag: String
        }
        type Query {
          parentById(id: ID!): Parent
        }
      `,
      resolvers: {
        Action: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? null,
        },
        Query: {
          parentById: (_: unknown, { id }: { id: string }) => ({
            id,
            action: { __typename: 'OnlyB', id: 'b', tag: 'only-b' },
          }),
        },
      },
      resolverValidationOptions: { requireResolversForResolveType: 'ignore' },
    });
    const wrap = (name: string, schema: typeof schemaA) => {
      const base = createDefaultExecutor(schema);
      return (request: ExecutionRequest) => {
        onSubgraphExecute?.(name, request);
        return base(request);
      };
    };
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'a',
          schema: schemaA,
          executor: wrap('a', schemaA),
          merge: {
            Parent: {
              selectionSet: '{ id }',
              fieldName: 'parentById',
              key: ({ id }: { id: string }) => id,
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
        {
          name: 'b',
          schema: schemaB,
          executor: wrap('b', schemaB),
          merge: {
            Parent: {
              selectionSet: '{ id }',
              fieldName: 'parentById',
              key: ({ id }: { id: string }) => id,
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
        {
          name: 'authors',
          schema: authors,
          executor: createDefaultExecutor(authors),
        },
      ],
      typeDefs: /* GraphQL */ `
        interface Tagged {
          tag: String
        }
        extend type Common implements Tagged
        extend type OnlyA implements Tagged
        extend type OnlyB implements Tagged
        extend type Parent {
          author: Author
        }
        type Author {
          id: ID!
          name: String!
        }
      `,
      resolvers: {
        Parent: {
          author: () => null,
        },
      },
      resolverValidationOptions: { requireResolversForResolveType: 'ignore' },
    });
    const field = (schema.getType('Parent') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'action.tag',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet,
          },
        ],
      },
    };
    return { schema, authorsSeen };
  }

  async function runClientAndAuthor(
    fieldOrder: 'action-first' | 'author-first',
    requiredSelectionSet?: string,
  ): Promise<{
    data: unknown;
    authorsSeen: Array<{ ids: string[] }>;
    joined: string;
  }> {
    const subgraphQueries: string[] = [];
    const { schema, authorsSeen } = buildAuthorSchema((_name, request) => {
      subgraphQueries.push(print(request.document));
    }, requiredSelectionSet);
    const actionSel = /* GraphQL */ `
      action {
        ... on Tagged {
          tag
        }
      }
    `;
    const authorSel = /* GraphQL */ `
      author {
        id
        name
      }
    `;
    const body =
      fieldOrder === 'action-first'
        ? `${actionSel}\n          ${authorSel}`
        : `${authorSel}\n          ${actionSel}`;
    const document = parse(/* GraphQL */ `
      {
        parent(id: "1") {
          id
          ${body}
        }
      }
    `);
    expect(validate(schema, document)).toEqual([]);
    const result = await exec(getBackboneExecutorBySchema(schema), { document });
    expect(result.errors).toBeUndefined();
    return { data: result.data, authorsSeen, joined: subgraphQueries.join('\n') };
  }

  it('keeps OnlyA.tag for author dep when client also requests exclusive tag', async () => {
    // Client selects Tagged.tag (exclusive OnlyA must stay intersection-null)
    // while Parent.author requiredSelectionSet still needs OnlyA.tag for the node.
    const { data, authorsSeen, joined } = await runClientAndAuthor('action-first');
    expect(data).toEqual({
      parent: {
        id: '1',
        // Exclusive OnlyA on the shareable path: client still intersection-null
        action: { tag: null },
        // Dep must still read OnlyA.tag ("7") for the author node
        author: { id: '7', name: 'A7' },
      },
    });
    expect(authorsSeen).toEqual([{ ids: ['7'] }]);
    // Dep must keep OnlyA.tag under an isolated __mesh_rss_* key so it does
    // not merge into the client-facing (pruned) action selection.
    expect(joined).toMatch(/__mesh_rss_action\s*:\s*action/);
    expect(joined).toMatch(/__mesh_rss_action[\s\S]*\.\.\. on OnlyA \{[^}]*\btag\b/);
  });

  it('isolates author dep when author is selected before exclusive client action', async () => {
    // Reverse field order: author visit inserts unaliased action dep first;
    // later pruned client action must not merge OnlyA.tag onto the client key.
    const { data, authorsSeen, joined } = await runClientAndAuthor('author-first');
    expect(data).toEqual({
      parent: {
        id: '1',
        action: { tag: null },
        author: { id: '7', name: 'A7' },
      },
    });
    expect(authorsSeen).toEqual([{ ids: ['7'] }]);
    expect(joined).toMatch(/__mesh_rss_action\s*:\s*action/);
    expect(joined).toMatch(/__mesh_rss_action[\s\S]*\.\.\. on OnlyA \{[^}]*\btag\b/);
  });

  it('isolates nested Action/OnlyA requiredSelectionSet from exclusive client tag', async () => {
    // Dep retains `... on Action { ... on OnlyA { tag } }` while the client
    // partition only has an OnlyA typename stub — compare across enclosing
    // fragment scopes so tag stays isolated (not leaked as "7").
    const { data, authorsSeen, joined } = await runClientAndAuthor(
      'action-first',
      '{ action { ... on Action { ... on OnlyA { tag } } } }',
    );
    expect(data).toEqual({
      parent: {
        id: '1',
        action: { tag: null },
        author: { id: '7', name: 'A7' },
      },
    });
    expect(authorsSeen).toEqual([{ ids: ['7'] }]);
    expect(joined).toMatch(/__mesh_rss_action\s*:\s*action/);
    expect(joined).toMatch(/__mesh_rss_action[\s\S]*\.\.\. on OnlyA \{[^}]*\btag\b/);
  });

  it('keeps OnlyA.tag for author dep when client requests only author', async () => {
    const subgraphQueries: string[] = [];
    const { schema, authorsSeen } = buildAuthorSchema((_name, request) => {
      subgraphQueries.push(print(request.document));
    });
    const document = parse(/* GraphQL */ `
      {
        parent(id: "1") {
          id
          author {
            id
            name
          }
        }
      }
    `);
    expect(validate(schema, document)).toEqual([]);
    const result = await exec(getBackboneExecutorBySchema(schema), { document });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      parent: {
        id: '1',
        author: { id: '7', name: 'A7' },
      },
    });
    expect(authorsSeen).toEqual([{ ids: ['7'] }]);
    const joined = subgraphQueries.join('\n');
    expect(joined).toMatch(/\.\.\. on OnlyA \{[^}]*\btag\b/);
  });
});
