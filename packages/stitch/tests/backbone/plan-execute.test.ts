import { GraphQLError, Kind, OperationTypeNode, parse, print } from 'graphql';
import { RESOLVE_TO_DIRECTIVE_SDL } from '@graphql-mesh/json-selection';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionResult } from '@graphql-tools/utils';
import { compileQueryPlanExecution } from '../../src/backbone/compileQueryPlan';
import {
  buildQueryPlan,
  coalesceFetchKey,
  executeQueryPlan,
  getBackboneExecutorBySchema,
  localFieldNodeContractKey,
  type PlanDraftNode,
} from '../../src/backbone/index';
import { getStitchingInfo } from '../../src/getStitchingInfo';
import { stitchSchemas } from '../../src/stitchSchemas';
import { planTree } from './planTree';

/** Mesh `@resolveTo` directive + scalars for typeDefs-based plan-execute cases. */
const RESOLVE_TO_TYPEDEFS = RESOLVE_TO_DIRECTIVE_SDL;

async function exec(
  executor: ReturnType<typeof getBackboneExecutorBySchema>,
  request: Parameters<typeof executor>[0],
): Promise<ExecutionResult> {
  return (await executor(request)) as ExecutionResult;
}

describe('stitching backbone', () => {
  const authors = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type User {
        id: ID!
        email: String
      }
      type Query {
        userById(id: ID!): User
      }
    `,
    resolvers: {
      Query: {
        userById: (_: unknown, { id }: { id: string }) => ({
          id,
          email: `${id}@example.com`,
        }),
      },
    },
  });

  const chirps = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Chirp {
        id: ID!
        text: String
        author: User
      }
      type User {
        id: ID!
        chirps: [Chirp]
      }
      type Query {
        userById(id: ID!): User
      }
    `,
    resolvers: {
      Query: {
        userById: (_: unknown, { id }: { id: string }) => ({ id }),
      },
      User: {
        chirps: (user: { id: string }) => [
          { id: `c-${user.id}`, text: 'hello', author: { id: user.id } },
        ],
      },
      Chirp: {
        author: (chirp: { author: { id: string } }) => chirp.author,
      },
    },
  });

  function createStitched() {
    return stitchSchemas({
      subschemas: [
        {
          schema: chirps,
          executor: createDefaultExecutor(chirps),
          merge: {
            User: {
              fieldName: 'userById',
              args: (originalResult: { id: string }) => ({
                id: originalResult.id,
              }),
              selectionSet: '{ id }',
            },
          },
          batch: true,
        },
        {
          schema: authors,
          executor: createDefaultExecutor(authors),
          merge: {
            User: {
              fieldName: 'userById',
              args: (originalResult: { id: string }) => ({
                id: originalResult.id,
              }),
              selectionSet: '{ id }',
            },
          },
          batch: true,
        },
      ],
    });
  }

  it('builds a complete plan for a merged type query', () => {
    const schema = createStitched();
    const document = parse(/* GraphQL */ `
      query ($id: ID!) {
        userById(id: $id) {
          id
          email
          chirps {
            id
            text
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    // Final plans flatten Sequence barriers; the execution is cached when there is
    // no Condition.
    expect(planTree(plan).kind === 'Fetch' || planTree(plan).kind === 'Parallel').toBe(true);
    expect(plan.plan).toBeDefined();
    expect(plan.plan!.dependencies.waits.length).toBeGreaterThan(0);
  });

  it('executes a merged query via the backbone executor', async () => {
    const schema = createStitched();
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, {
      document: parse(/* GraphQL */ `
        query ($id: ID!) {
          userById(id: $id) {
            id
            email
            chirps {
              id
              text
            }
          }
        }
      `),
      variables: { id: '1' },
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      userById: {
        id: '1',
        email: '1@example.com',
        chirps: [{ id: 'c-1', text: 'hello' }],
      },
    });
  });

  it('stamps runIf for root @skip/@include and caches a dependencies', async () => {
    const schema = createStitched();
    const document = parse(/* GraphQL */ `
      query ($id: ID!, $skipEmail: Boolean!) {
        userById(id: $id) @skip(if: $skipEmail) {
          id
          email
        }
      }
    `);
    const planSkip = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const planInclude = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(planSkip.incompleteReasons).toEqual(new Set());
    // runIf keeps the node set fixed (no Condition) so dependencies caches.
    expect(planTree(planSkip).kind).not.toBe('Condition');
    expect(planSkip.plan).toBeDefined();
    // Response projection is built once with the client operation (gated sels).
    expect(planSkip.projection).toBeDefined();
    expect(planSkip.projection!.root.selections.length).toBeGreaterThan(0);
    const node = planSkip.plan.nodes.find(n => n.kind === 'Fetch');
    expect(node?.kind).toBe('Fetch');
    // DNF: OR of AND-groups (single skip clause → one group).
    expect((node as any).runIf).toEqual([[{ variable: 'skipEmail', equals: false }]]);
    // Same structure regardless of variable map (one cached plan shape).
    expect(planTree(planInclude).kind).toBe(planTree(planSkip).kind);

    const executor = getBackboneExecutorBySchema(schema);
    const skipped = await exec(executor, {
      document,
      variables: { id: '1', skipEmail: true },
      context: {},
    });
    expect(skipped.errors).toBeUndefined();
    expect(skipped.data).toEqual({});

    const included = await exec(executor, {
      document,
      variables: { id: '1', skipEmail: false },
      context: {},
    });
    expect(included.errors).toBeUndefined();
    expect(included.data).toEqual({
      userById: { id: '1', email: '1@example.com' },
    });
  });

  it('projection plan gates nested @include without re-collecting at execute', async () => {
    const schema = createStitched();
    const document = parse(/* GraphQL */ `
      query ($id: ID!, $withEmail: Boolean!) {
        userById(id: $id) {
          id
          email @include(if: $withEmail)
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.projection).toBeDefined();
    expect(plan.projection!.root.stable).toBe(false);

    const executor = getBackboneExecutorBySchema(schema);
    const withoutEmail = await exec(executor, {
      document,
      variables: { id: '1', withEmail: false },
      context: {},
    });
    expect(withoutEmail.errors).toBeUndefined();
    expect(withoutEmail.data).toEqual({ userById: { id: '1' } });

    const withEmail = await exec(executor, {
      document,
      variables: { id: '1', withEmail: true },
      context: {},
    });
    expect(withEmail.errors).toBeUndefined();
    expect(withEmail.data).toEqual({
      userById: { id: '1', email: '1@example.com' },
    });
  });

  it('OR-merges Island runIf when dual @include fragments select the same local field', async () => {
    let badgeCalls = 0;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: authors,
          executor: createDefaultExecutor(authors),
          merge: {
            User: {
              fieldName: 'userById',
              args: (originalResult: { id: string }) => ({
                id: originalResult.id,
              }),
              selectionSet: '{ id }',
            },
          },
          batch: true,
        },
      ],
      typeDefs: /* GraphQL */ `
        type Viewer {
          badge: String
        }
        extend type Query {
          viewer: Viewer
        }
      `,
      resolvers: {
        Query: {
          viewer: () => ({}),
        },
        Viewer: {
          badge: () => {
            badgeCalls += 1;
            return 'gold';
          },
        },
      },
    });

    const document = parse(/* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        viewer {
          ... @include(if: $a) {
            badge
          }
          ... @include(if: $b) {
            badge
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());

    const collectIslands = (n: PlanDraftNode, out: PlanDraftNode[] = []): PlanDraftNode[] => {
      if (n.kind === 'Island') {
        out.push(n);
        if (n.continue) {
          collectIslands(n.continue, out);
        }
      } else if (n.kind === 'Sequence' || n.kind === 'Parallel') {
        for (const c of n.nodes) {
          collectIslands(c, out);
        }
      } else if (n.kind === 'Condition') {
        if (n.ifClause) {
          collectIslands(n.ifClause, out);
        }
        if (n.elseClause) {
          collectIslands(n.elseClause, out);
        }
      }
      return out;
    };
    const badgeIslands = collectIslands(planTree(plan)).filter(
      i => i.kind === 'Island' && i.fieldNode.name.value === 'badge',
    );
    // Same-field Islands merge; both fragment gates must survive as OR.
    expect(badgeIslands).toHaveLength(1);
    expect((badgeIslands[0] as any).runIf).toEqual(
      expect.arrayContaining([
        [{ variable: 'a', equals: true }],
        [{ variable: 'b', equals: true }],
      ]),
    );
    expect((badgeIslands[0] as any).runIf).toHaveLength(2);

    const executor = getBackboneExecutorBySchema(schema);

    badgeCalls = 0;
    const onlyB = await exec(executor, {
      document,
      variables: { a: false, b: true },
      context: {},
    });
    expect(onlyB.errors).toBeUndefined();
    expect(onlyB.data).toEqual({ viewer: { badge: 'gold' } });
    expect(badgeCalls).toBe(1);

    badgeCalls = 0;
    const onlyA = await exec(executor, {
      document,
      variables: { a: true, b: false },
      context: {},
    });
    expect(onlyA.errors).toBeUndefined();
    expect(onlyA.data).toEqual({ viewer: { badge: 'gold' } });
    expect(badgeCalls).toBe(1);

    badgeCalls = 0;
    const neither = await exec(executor, {
      document,
      variables: { a: false, b: false },
      context: {},
    });
    expect(neither.errors).toBeUndefined();
    expect(neither.data).toEqual({ viewer: {} });
    expect(badgeCalls).toBe(0);
  });

  it('keeps occurrence gates on Island subfields after coalesce (label@$a / details@$b)', async () => {
    let labelCalls = 0;
    let detailsCalls = 0;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: authors,
          executor: createDefaultExecutor(authors),
          merge: {
            User: {
              fieldName: 'userById',
              args: (originalResult: { id: string }) => ({
                id: originalResult.id,
              }),
              selectionSet: '{ id }',
            },
          },
          batch: true,
        },
      ],
      typeDefs: /* GraphQL */ `
        type Badge {
          label: String
          details: String
        }
        type Viewer {
          badge: Badge
        }
        extend type Query {
          viewer: Viewer
        }
      `,
      resolvers: {
        Query: {
          viewer: () => ({}),
        },
        Viewer: {
          badge: () => ({}),
        },
        Badge: {
          label: () => {
            labelCalls += 1;
            return 'gold';
          },
          details: () => {
            detailsCalls += 1;
            return 'vip';
          },
        },
      },
    });

    const document = parse(/* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        viewer {
          ... @include(if: $a) {
            badge {
              label
            }
          }
          ... @include(if: $b) {
            badge {
              details
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const collectIslands = (n: PlanDraftNode, out: PlanDraftNode[] = []): PlanDraftNode[] => {
      if (n.kind === 'Island') {
        out.push(n);
        if (n.continue) {
          collectIslands(n.continue, out);
        }
      } else if (n.kind === 'Sequence' || n.kind === 'Parallel') {
        for (const c of n.nodes) {
          collectIslands(c, out);
        }
      } else if (n.kind === 'Condition') {
        if (n.ifClause) {
          collectIslands(n.ifClause, out);
        }
        if (n.elseClause) {
          collectIslands(n.elseClause, out);
        }
      }
      return out;
    };
    const badgeIslands = collectIslands(planTree(plan)).filter(
      i => i.kind === 'Island' && i.fieldNode.name.value === 'badge',
    );
    expect(badgeIslands).toHaveLength(1);
    const printed = print((badgeIslands[0] as any).fieldNode);
    expect(printed).toMatch(/@include\(if: \$a\)/);
    expect(printed).toMatch(/@include\(if: \$b\)/);
    expect(printed).toMatch(/label/);
    expect(printed).toMatch(/details/);

    const executor = getBackboneExecutorBySchema(schema);

    labelCalls = 0;
    detailsCalls = 0;
    const onlyA = await exec(executor, {
      document,
      variables: { a: true, b: false },
      context: {},
    });
    expect(onlyA.errors).toBeUndefined();
    expect(onlyA.data).toEqual({ viewer: { badge: { label: 'gold' } } });
    expect(labelCalls).toBe(1);
    expect(detailsCalls).toBe(0);

    labelCalls = 0;
    detailsCalls = 0;
    const onlyB = await exec(executor, {
      document,
      variables: { a: false, b: true },
      context: {},
    });
    expect(onlyB.errors).toBeUndefined();
    expect(onlyB.data).toEqual({ viewer: { badge: { details: 'vip' } } });
    expect(labelCalls).toBe(0);
    expect(detailsCalls).toBe(1);

    labelCalls = 0;
    detailsCalls = 0;
    const neither = await exec(executor, {
      document,
      variables: { a: false, b: false },
      context: {},
    });
    expect(neither.errors).toBeUndefined();
    expect(neither.data).toEqual({ viewer: {} });
    expect(labelCalls + detailsCalls).toBe(0);
  });

  it('foreign entity field dual @include: OR runIf; both-false skips foreign resolver', async () => {
    let emailCalls = 0;
    const authorsLocal = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          email: String
        }
        type Query {
          userById(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          userById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        User: {
          email: () => {
            emailCalls += 1;
            return 'e@example.com';
          },
        },
      },
    });
    // Distinct client-facing root so email cannot be fetched from the same
    // root node — must go through the authors User merge entry (entity Fetch).
    const chirpsLocal = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          chirps: [String]
        }
        type Query {
          chirpUser(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          chirpUser: (_: unknown, { id }: { id: string }) => ({
            id,
            chirps: ['c1'],
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: chirpsLocal,
          executor: createDefaultExecutor(chirpsLocal),
          merge: {
            User: {
              // Authors owns the merge entry; chirps only provides the root.
              fieldName: 'chirpUser',
              args: (originalResult: { id: string }) => ({ id: originalResult.id }),
              selectionSet: '{ id }',
            },
          },
          batch: true,
        },
        {
          schema: authorsLocal,
          executor: createDefaultExecutor(authorsLocal),
          merge: {
            User: {
              fieldName: 'userById',
              args: (originalResult: { id: string }) => ({ id: originalResult.id }),
              selectionSet: '{ id }',
            },
          },
          batch: true,
        },
      ],
    });
    const document = parse(/* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        chirpUser(id: "1") {
          id
          ... @include(if: $a) {
            email
          }
          ... @include(if: $b) {
            email
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const entityEmailFetches: any[] = [];
    const walk = (n: any) => {
      if (!n || typeof n !== 'object') return;
      if (
        n.kind === 'Fetch' &&
        n.entityTypeName === 'User' &&
        JSON.stringify(n.selectionSet ?? '').includes('email')
      ) {
        entityEmailFetches.push(n);
      }
      if (Array.isArray(n.nodes)) n.nodes.forEach(walk);
      if (n.continue) walk(n.continue);
    };
    walk(planTree(plan));
    expect(entityEmailFetches.length).toBeGreaterThanOrEqual(1);
    expect(entityEmailFetches.some((f: any) => f.runIf != null)).toBe(true);

    const executor = getBackboneExecutorBySchema(schema);

    emailCalls = 0;
    const onlyA = await exec(executor, {
      document,
      variables: { a: true, b: false },
      context: {},
    });
    expect(onlyA.errors).toBeUndefined();
    expect(onlyA.data).toEqual({
      chirpUser: { id: '1', email: 'e@example.com' },
    });
    expect(emailCalls).toBeGreaterThanOrEqual(1);

    emailCalls = 0;
    const onlyB = await exec(executor, {
      document,
      variables: { a: false, b: true },
      context: {},
    });
    expect(onlyB.errors).toBeUndefined();
    expect(onlyB.data).toEqual({
      chirpUser: { id: '1', email: 'e@example.com' },
    });
    expect(emailCalls).toBeGreaterThanOrEqual(1);

    emailCalls = 0;
    const neither = await exec(executor, {
      document,
      variables: { a: false, b: false },
      context: {},
    });
    expect(neither.errors).toBeUndefined();
    expect(neither.data).toEqual({ chirpUser: { id: '1' } });
    expect(emailCalls).toBe(0);
  });

  it('mutation order follows first active occurrence (gated increment, reset, increment)', async () => {
    // Spec CollectFields: when $early=false, reset runs before the late increment.
    const order: string[] = [];
    let value = 0;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Mutation {
                increment: Int
                reset: Int
              }
              type Query {
                _empty: String
              }
            `,
            resolvers: {
              Mutation: {
                increment: () => {
                  order.push('increment');
                  value += 1;
                  return value;
                },
                reset: () => {
                  order.push('reset');
                  value = 0;
                  return value;
                },
              },
            },
          }),
        },
      ],
    });
    const document = parse(/* GraphQL */ `
      mutation ($early: Boolean!) {
        increment @include(if: $early)
        reset
        increment
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);

    order.length = 0;
    value = 0;
    const lateOnly = await exec(executor, {
      document,
      variables: { early: false },
      context: {},
    });
    expect(lateOnly.errors).toBeUndefined();
    expect(order).toEqual(['reset', 'increment']);
    expect(lateOnly.data).toEqual({ reset: 0, increment: 1 });

    order.length = 0;
    value = 0;
    const both = await exec(executor, {
      document,
      variables: { early: true },
      context: {},
    });
    expect(both.errors).toBeUndefined();
    // Both active → one increment call at the first occurrence (before reset).
    expect(order).toEqual(['increment', 'reset']);
    expect(both.data).toEqual({ increment: 1, reset: 0 });
  });

  it('mutation coalesce ignores argument order when grouping occurrences', async () => {
    let calls = 0;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type Mutation {
                increment(by: Int, limit: Int): Int
                noop: Int
              }
              type Query {
                _empty: String
              }
            `,
            resolvers: {
              Mutation: {
                increment: (_: unknown, { by }: { by?: number }) => {
                  calls += 1;
                  return by ?? 1;
                },
                noop: () => 0,
              },
            },
          }),
        },
      ],
    });
    const document = parse(/* GraphQL */ `
      mutation {
        increment(by: 1, limit: 10)
        noop
        increment(limit: 10, by: 1)
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    calls = 0;
    const result = await exec(executor, { document, variables: {}, context: {} });
    expect(result.errors).toBeUndefined();
    // Same arg set (order-insensitive) → one increment call despite intervening noop.
    expect(calls).toBe(1);
    expect(result.data).toEqual({ increment: 1, noop: 0 });
  });

  it('root coalesce keeps occurrence gates on mutation subfields', async () => {
    let sawA = 0;
    let sawB = 0;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              type UpdateResult {
                a: String
                b: String
              }
              type Mutation {
                update: UpdateResult
              }
              type Query {
                _empty: String
              }
            `,
            resolvers: {
              Mutation: {
                update: () => ({
                  get a() {
                    sawA += 1;
                    return 'A';
                  },
                  get b() {
                    sawB += 1;
                    return 'B';
                  },
                }),
              },
            },
          }),
        },
      ],
    });
    const document = parse(/* GraphQL */ `
      mutation ($a: Boolean!, $b: Boolean!) {
        ... @include(if: $a) {
          update {
            a
          }
        }
        ... @include(if: $b) {
          update {
            b
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const executor = getBackboneExecutorBySchema(schema);

    sawA = 0;
    sawB = 0;
    const onlyB = await exec(executor, {
      document,
      variables: { a: false, b: true },
      context: {},
    });
    expect(onlyB.errors).toBeUndefined();
    expect(onlyB.data).toEqual({ update: { b: 'B' } });
    expect(sawA).toBe(0);
    expect(sawB).toBe(1);

    sawA = 0;
    sawB = 0;
    const onlyA = await exec(executor, {
      document,
      variables: { a: true, b: false },
      context: {},
    });
    expect(onlyA.errors).toBeUndefined();
    expect(onlyA.data).toEqual({ update: { a: 'A' } });
    expect(sawA).toBe(1);
    expect(sawB).toBe(0);
  });

  it('abstract mutation result keeps occurrence gates on concrete selections', async () => {
    let sawA = 0;
    let sawB = 0;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: makeExecutableSchema({
            typeDefs: /* GraphQL */ `
              interface UpdateResult {
                id: ID!
              }
              type ConcreteUpdate implements UpdateResult {
                id: ID!
                a: String
                b: String
              }
              type Mutation {
                update: UpdateResult
              }
              type Query {
                _empty: String
              }
            `,
            resolvers: {
              UpdateResult: {
                __resolveType: () => 'ConcreteUpdate',
              },
              Mutation: {
                update: () => ({
                  id: '1',
                  get a() {
                    sawA += 1;
                    return 'A';
                  },
                  get b() {
                    sawB += 1;
                    return 'B';
                  },
                }),
              },
            },
          }),
        },
      ],
    });
    const document = parse(/* GraphQL */ `
      mutation ($a: Boolean!, $b: Boolean!) {
        ... @include(if: $a) {
          update {
            ... on ConcreteUpdate {
              a
            }
          }
        }
        ... @include(if: $b) {
          update {
            ... on ConcreteUpdate {
              b
            }
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);

    sawA = 0;
    sawB = 0;
    const onlyB = await exec(executor, {
      document,
      variables: { a: false, b: true },
      context: {},
    });
    expect(onlyB.errors).toBeUndefined();
    expect(onlyB.data).toEqual({ update: { b: 'B' } });
    expect(sawA).toBe(0);
    expect(sawB).toBe(1);
  });

  it('ANDs nested same-name @include ($outer fragment + $inner field) across flatten', async () => {
    // `... @include(if:$outer) { badge @include(if:$inner) }` — both gates apply.
    // Flatten must not drop $outer when the field already has @include.
    let badgeCalls = 0;
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: authors,
          executor: createDefaultExecutor(authors),
          merge: {
            User: {
              fieldName: 'userById',
              args: (originalResult: { id: string }) => ({
                id: originalResult.id,
              }),
              selectionSet: '{ id }',
            },
          },
          batch: true,
        },
      ],
      typeDefs: /* GraphQL */ `
        type Viewer {
          badge: String
        }
        extend type Query {
          viewer: Viewer
        }
      `,
      resolvers: {
        Query: {
          viewer: () => ({}),
        },
        Viewer: {
          badge: () => {
            badgeCalls += 1;
            return 'gold';
          },
        },
      },
    });

    const document = parse(/* GraphQL */ `
      query ($outer: Boolean!, $inner: Boolean!) {
        viewer {
          ... @include(if: $outer) {
            badge @include(if: $inner)
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());

    const collectIslands = (n: PlanDraftNode, out: PlanDraftNode[] = []): PlanDraftNode[] => {
      if (n.kind === 'Island') {
        out.push(n);
        if (n.continue) {
          collectIslands(n.continue, out);
        }
      } else if (n.kind === 'Sequence' || n.kind === 'Parallel') {
        for (const c of n.nodes) {
          collectIslands(c, out);
        }
      } else if (n.kind === 'Condition') {
        if (n.ifClause) {
          collectIslands(n.ifClause, out);
        }
        if (n.elseClause) {
          collectIslands(n.elseClause, out);
        }
      }
      return out;
    };
    const badgeIslands = collectIslands(planTree(plan)).filter(
      i => i.kind === 'Island' && i.fieldNode.name.value === 'badge',
    );
    expect(badgeIslands).toHaveLength(1);
    // Conjunction: one AND-group with both variables.
    expect((badgeIslands[0] as any).runIf).toEqual([
      expect.arrayContaining([
        { variable: 'outer', equals: true },
        { variable: 'inner', equals: true },
      ]),
    ]);

    const executor = getBackboneExecutorBySchema(schema);

    badgeCalls = 0;
    const both = await exec(executor, {
      document,
      variables: { outer: true, inner: true },
      context: {},
    });
    expect(both.errors).toBeUndefined();
    expect(both.data).toEqual({ viewer: { badge: 'gold' } });
    expect(badgeCalls).toBe(1);

    badgeCalls = 0;
    const outerOnly = await exec(executor, {
      document,
      variables: { outer: true, inner: false },
      context: {},
    });
    expect(outerOnly.errors).toBeUndefined();
    expect(outerOnly.data).toEqual({ viewer: {} });
    expect(badgeCalls).toBe(0);

    badgeCalls = 0;
    const innerOnly = await exec(executor, {
      document,
      variables: { outer: false, inner: true },
      context: {},
    });
    expect(innerOnly.errors).toBeUndefined();
    expect(innerOnly.data).toEqual({ viewer: {} });
    expect(badgeCalls).toBe(0);
  });

  it('marks additionalResolvers as islands and still hydrates merge keys', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: authors,
          executor: createDefaultExecutor(authors),
          merge: {
            User: {
              fieldName: 'userById',
              args: (originalResult: { id: string }) => ({
                id: originalResult.id,
              }),
              selectionSet: '{ id }',
            },
          },
          batch: true,
        },
      ],
      typeDefs: /* GraphQL */ `
        extend type Query {
          me: User
        }
      `,
      resolvers: {
        Query: {
          me: () => ({ id: '42' }),
        },
      },
    });

    const stitchingInfo = getStitchingInfo(schema)!;
    expect(stitchingInfo.localFields.get('Query')?.has('me')).toBe(true);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, {
      document: parse(/* GraphQL */ `
        {
          me {
            id
            email
          }
        }
      `),
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      me: { id: '42', email: '42@example.com' },
    });
  });

  it('plans pure __typename as Island (no schema-execute escape)', async () => {
    const schema = createStitched();
    const document = parse(/* GraphQL */ `
      {
        __typename
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    expect(planTree(plan).kind).toBe('Island');
    expect((planTree(plan) as any).fieldNode.name.value).toBe('__typename');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ __typename: 'Query' });
  });

  it('plans encapsulate @resolveTo(__typename) as Island with resolveToTypename', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          echo(argument: String): String
        }
      `,
      resolvers: {
        Query: {
          echo: (_: unknown, { argument }: { argument?: string | null }) => argument ?? null,
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type GroupQuery {
          echo(argument: String): String
        }
        extend type Query {
          Group: GroupQuery!
        }
      `,
      resolvers: {
        // Register Query.Group as a local field for planning; execute uses
        // resolveToTypename (no generated additionalResolvers bridge).
        Query: {
          Group: () => {
            throw new Error('resolveToTypename should write without this resolver');
          },
        },
        // Nested field is a true user additionalResolver (non-resolveTo).
        GroupQuery: {
          echo: (_root: unknown, { argument }: { argument?: string | null }) => argument ?? null,
        },
      },
    });
    // Stamp encapsulate `@resolveTo(__typename)` without a generated resolver.
    const groupField = (schema.getType('Query') as any).getFields().Group;
    groupField.extensions = {
      ...groupField.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: '__typename',
          },
        ],
      },
    };
    delete groupField.resolve;

    const document = parse(/* GraphQL */ `
      {
        Group {
          echo(argument: "hi")
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    expect(planTree(plan).kind).toBe('Island');
    expect((planTree(plan) as any).resolveToTypename).toBe('Query');
    expect((planTree(plan) as any).fieldNode.name.value).toBe('Group');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      Group: { echo: 'hi' },
    });
  });

  // Encapsulate `@resolveTo(__typename)` returns a string parent; nested locals
  // must be planned on the root Island continue or projectDataToOperation
  // leaves `"Group": "Query"`.
  it('plans nested locals under non-merged root Island continue (encapsulate)', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: authors,
          executor: createDefaultExecutor(authors),
        },
      ],
      typeDefs: /* GraphQL */ `
        type GroupQuery {
          echo(argument: String): String
        }
        extend type Query {
          Group: GroupQuery!
        }
      `,
      resolvers: {
        Query: {
          Group: () => 'Query',
        },
        GroupQuery: {
          echo: (_root: unknown, { argument }: { argument?: string | null }) => argument ?? null,
        },
      },
    });

    const stitchingInfo = getStitchingInfo(schema)!;
    expect(stitchingInfo.localFields.get('Query')?.has('Group')).toBe(true);
    expect(stitchingInfo.localFields.get('GroupQuery')?.has('echo')).toBe(true);

    const document = parse(/* GraphQL */ `
      {
        Group {
          echo(argument: "hi")
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    expect(planTree(plan).kind).toBe('Island');
    expect((planTree(plan) as any).fieldNode.name.value).toBe('Group');
    expect((planTree(plan) as any).continue).toBeDefined();
    expect((planTree(plan) as any).continue.kind).toBe('Island');
    expect((planTree(plan) as any).continue.fieldNode.name.value).toBe('echo');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      Group: { echo: 'hi' },
    });
  });

  // Encapsulate transform stamps `_encapsulated_<groupName>_<field>` (not
  // sourceName). Without stripping the group prefix, Fetch planning misses the
  // remote field and falls back to a dead Island (#4962 / bridge-drop).
  it('plans encapsulate group-prefixed @resolveTo as Fetch (not Island)', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          heartbeat: String!
        }
      `,
      resolvers: {
        Query: {
          heartbeat: () => 'ok',
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'BooksService',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type LibraryQuery {
          heartbeat: String!
        }
        type PlatformQuery {
          library: LibraryQuery!
        }
        extend type Query {
          platform: PlatformQuery!
        }
      `,
      resolvers: {
        Query: {
          platform: () => {
            throw new Error('resolveToTypename should write without this resolver');
          },
        },
        PlatformQuery: {
          library: () => {
            throw new Error('resolveToTypename should write without this resolver');
          },
        },
        LibraryQuery: {
          heartbeat: () => {
            throw new Error('resolveTo Fetch should run without this resolver');
          },
        },
      },
    });
    const platformField = (schema.getType('Query') as any).getFields().platform;
    platformField.extensions = {
      ...platformField.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'BooksService',
            sourceTypeName: 'Query',
            sourceFieldName: '__typename',
          },
        ],
      },
    };
    delete platformField.resolve;
    const libraryField = (schema.getType('PlatformQuery') as any).getFields().library;
    libraryField.extensions = {
      ...libraryField.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'BooksService',
            sourceTypeName: 'Query',
            sourceFieldName: '__typename',
          },
        ],
      },
    };
    delete libraryField.resolve;
    const heartbeatField = (schema.getType('LibraryQuery') as any).getFields().heartbeat;
    heartbeatField.extensions = {
      ...heartbeatField.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'BooksService',
            sourceTypeName: 'Query',
            // Group name prefix from encapsulate transform (not sourceName).
            sourceFieldName: '_encapsulated_library_heartbeat',
          },
        ],
      },
    };
    delete heartbeatField.resolve;

    const document = parse(/* GraphQL */ `
      {
        platform {
          library {
            heartbeat
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    expect(planTree(plan).kind).toBe('Island');
    expect((planTree(plan) as any).resolveToTypename).toBe('Query');
    const libraryIsland = (planTree(plan) as any).continue;
    expect(libraryIsland?.kind).toBe('Island');
    expect(libraryIsland?.resolveToTypename).toBe('Query');
    const heartbeatNode = libraryIsland?.continue;
    expect(heartbeatNode?.kind).toBe('Fetch');
    expect(heartbeatNode?.resolveToWrite?.responseKey).toBe('heartbeat');
    expect(heartbeatNode?.rootField?.name.value).toBe('heartbeat');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      platform: { library: { heartbeat: 'ok' } },
    });
  });

  // Prefix transform (`includeRootOperations`): configs name sourceFieldName with
  // the public prefixed form (`Githubsearch`) while the transport still exposes
  // `search`. Strip sourceName so first-class resolveTo hits the remote field
  // (postgres-geodb / similar) instead of Incomplete stitch plan.
  it('plans sourceName-prefixed @resolveTo sourceFieldName as Fetch', async () => {
    const github = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          search(query: String!): [User!]!
        }
        type User {
          login: String!
        }
      `,
      resolvers: {
        Query: {
          search: (_: unknown, args: { query: string }) => [{ login: `u:${args.query}` }],
        },
      },
    });
    const geo = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          city: City!
        }
        type City {
          name: String!
        }
      `,
      resolvers: {
        Query: { city: () => ({ name: 'Istanbul' }) },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'Geo', schema: geo, executor: createDefaultExecutor(geo) },
        { name: 'Github', schema: github, executor: createDefaultExecutor(github) },
      ],
      typeDefs: /* GraphQL */ `
        extend type City {
          developers: [User!]
        }
      `,
      // Resolver registers City.developers in stitchingInfo.localFields; delete
      // after stitch so planning uses @resolveTo (same pattern as encapsulate tests).
      resolvers: {
        City: {
          developers: () => {
            throw new Error('resolveTo Fetch should run without this resolver');
          },
        },
      },
    });
    const developers = (schema.getType('City') as any).getFields().developers;
    developers.extensions = {
      ...developers.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Github',
            sourceTypeName: 'Query',
            // Prefixed public name (as in .meshrc); remote field is `search`.
            sourceFieldName: 'Githubsearch',
            sourceArgs: { query: '{root.name}' },
          },
        ],
      },
    };
    delete developers.resolve;

    const document = parse(/* GraphQL */ `
      {
        city {
          name
          developers {
            login
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const fetches: any[] = [];
    const walk = (n: any) => {
      if (!n) return;
      if (n.kind === 'Fetch') fetches.push(n);
      if (n.continue) walk(n.continue);
      if (n.nodes) for (const c of n.nodes) walk(c);
    };
    walk(planTree(plan));
    expect(fetches.some(f => f.resolveToWrite && f.rootField?.name?.value === 'search')).toBe(true);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      city: { name: 'Istanbul', developers: [{ login: 'u:Istanbul' }] },
    });
  });

  // Colliding remote suffixes: prefer gateway field name over first underscore split.
  it('maps encapsulate group-prefixed resolveTo using gateway field name when suffixes collide', async () => {
    const seen: string[] = [];
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          heartbeat: String!
          group_heartbeat: String!
        }
      `,
      resolvers: {
        Query: {
          heartbeat: () => {
            seen.push('heartbeat');
            return 'hb';
          },
          group_heartbeat: () => {
            seen.push('group_heartbeat');
            return 'ghb';
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'BooksService',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type LibraryQuery {
          heartbeat: String!
        }
        extend type Query {
          library: LibraryQuery!
        }
      `,
      resolvers: {
        Query: {
          library: () => ({}),
        },
        LibraryQuery: {
          heartbeat: () => {
            throw new Error('resolveTo Fetch should run without this resolver');
          },
        },
      },
    });
    const libraryField = (schema.getType('Query') as any).getFields().library;
    libraryField.extensions = {
      ...libraryField.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'BooksService',
            sourceTypeName: 'Query',
            sourceFieldName: '__typename',
          },
        ],
      },
    };
    delete libraryField.resolve;
    const heartbeatField = (schema.getType('LibraryQuery') as any).getFields().heartbeat;
    heartbeatField.extensions = {
      ...heartbeatField.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'BooksService',
            sourceTypeName: 'Query',
            // First underscore split would pick group_heartbeat; gateway field is heartbeat.
            sourceFieldName: '_encapsulated_library_group_heartbeat',
          },
        ],
      },
    };
    delete heartbeatField.resolve;

    const document = parse(/* GraphQL */ `
      {
        library {
          heartbeat
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findHb = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'heartbeat') {
        return n;
      }
      if (n.continue) {
        const c = findHb(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findHb(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findHb(planTree(plan));
    expect(node?.kind).toBe('Fetch');
    expect(node?.rootField?.name.value).toBe('heartbeat');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(seen).toEqual(['heartbeat']);
    expect(result.data).toEqual({
      library: { heartbeat: 'hb' },
    });
  });

  it('plans @resolveTo as Fetch with resolveToWrite (first-class node)', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Bundle {
          items: [Item]
        }
        type Query {
          complexData(id: String!): Bundle
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) =>
            id === 'full' ? { items: [{ key: 'key1' }] } : { items: [] },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          complexDataItem: Item
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 'full' }, { id: 'empty' }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    // Stamp @resolveTo the same way compose does (extensions.directives).
    const targetType = schema.getType('Target') as any;
    const field = targetType.getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { id: '{root.id}' },
            // Bracket form (compose / lodash toPath); also accept items.0.
            result: 'items[0]',
          },
        ],
      },
    };

    const document = parse(/* GraphQL */ `
      {
        targets {
          id
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const findResolveToFetch = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') return n;
      if (n.continue) {
        const c = findResolveToFetch(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findResolveToFetch(c);
          if (f) return f;
        }
      }
      return null;
    };
    // Root may be Parallel[Island/Fetch targets, Fetch complexDataItem] or nested continue.
    const resolveFetch = findResolveToFetch(planTree(plan));
    expect(resolveFetch).toBeTruthy();
    expect(resolveFetch.subschema.name).toBe('Subgraph1');
    expect(resolveFetch.rootField.name.value).toBe('complexData');
    expect(resolveFetch.resolveToWrite.argsFromParent).toEqual({ id: 'id' });
    expect(resolveFetch.resolveToWrite.sourceArgTemplates).toBeUndefined();
    expect(resolveFetch.resolveToWrite.sourceArgsJsonSelection).toMatch(/\$this\.id/);
    expect(resolveFetch.resolveToWrite.resultPath).toBe('items[0]');
    expect(resolveFetch.parentTypeName).toBe('Target');
    expect(resolveFetch.resolveToWrite.operation).toBe('query');
    // Selection wrap must use field `items`, not literal `items[0]`.
    const wrapped = resolveFetch.rootField.selectionSet;
    expect(wrapped.selections).toHaveLength(1);
    expect(wrapped.selections[0].kind).toBe('Field');
    expect(wrapped.selections[0].name.value).toBe('items');
    expect(print(wrapped)).toContain('items');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [
        { id: 'full', complexDataItem: { key: 'key1' } },
        { id: 'empty', complexDataItem: null },
      ],
    });
  });

  // Prefer SDL `@resolveTo` in typeDefs over manually stamping extensions.directives.
  it('plans @resolveTo from typeDefs SDL as Fetch with resolveToWrite', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Bundle {
          items: [Item]
        }
        type Query {
          complexData(id: String!): Bundle
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) =>
            id === 'full' ? { items: [{ key: 'key1' }] } : { items: [] },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        ${RESOLVE_TO_TYPEDEFS}
        type Item {
          key: String
        }
        type Target {
          id: String
          complexDataItem: Item
            @resolveTo(
              sourceName: "Subgraph1"
              sourceTypeName: "Query"
              sourceFieldName: "complexData"
              sourceArgs: { id: "{root.id}" }
              result: "items[0]"
            )
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 'full' }, { id: 'empty' }],
        },
      },
    });

    const document = parse(/* GraphQL */ `
      {
        targets {
          id
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const findResolveToFetch = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') return n;
      if (n.continue) {
        const c = findResolveToFetch(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findResolveToFetch(c);
          if (f) return f;
        }
      }
      return null;
    };
    const resolveFetch = findResolveToFetch(planTree(plan));
    expect(resolveFetch).toBeTruthy();
    expect(resolveFetch.subschema.name).toBe('Subgraph1');
    expect(resolveFetch.rootField.name.value).toBe('complexData');
    expect(resolveFetch.resolveToWrite.argsFromParent).toEqual({ id: 'id' });
    expect(resolveFetch.resolveToWrite.resultPath).toBe('items[0]');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [
        { id: 'full', complexDataItem: { key: 'key1' } },
        { id: 'empty', complexDataItem: null },
      ],
    });
  });

  it('plans BatchFetch from typeDefs SDL with nested sourceArgs + additionalArgs leaves', async () => {
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        input AuthorFilter {
          country: String
          language: String
        }
        type Query {
          authors(ids: [ID], filter: AuthorFilter): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (
            _: unknown,
            { ids, filter }: { ids: string[]; filter?: { country?: string; language?: string } },
          ) =>
            ids.map(id => ({
              id,
              name: `${filter?.language ?? ''}:${filter?.country ?? ''}:${id}`,
            })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          country: String!
          language: String!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: '0', authorId: '1', country: 'TR', language: 'tr' },
            { id: '1', authorId: '2', country: 'US', language: 'en' },
          ],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        ${RESOLVE_TO_TYPEDEFS}
        extend type Book {
          author: Author
            @resolveTo(
              sourceName: "authors"
              sourceTypeName: "Query"
              sourceFieldName: "authors"
              keyField: "authorId"
              keysArg: "ids"
              valueKeyField: "id"
              sourceArgs: { filter: { country: "{root.country}" } }
              additionalArgs: { filter: { language: "{root.language}" } }
            )
        }
      `,
      resolvers: {
        // Mark Book.author local; plan uses @resolveTo BatchFetch (stub unused).
        Book: {
          author: () => null,
        },
      },
    });

    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findAuthor = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') {
        return n;
      }
      if (n.continue) {
        const c = findAuthor(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findAuthor(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findAuthor(planTree(plan));
    expect(node?.kind).toBe('BatchFetch');
    expect(node.resolveToBatch.additionalArgTemplates).toBeUndefined();
    expect(node.resolveToBatch.additionalArgsJsonSelection).toMatch(/\$this\.country/);
    expect(node.resolveToBatch.additionalArgsJsonSelection).toMatch(/\$this\.language/);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [{ author: { id: '1', name: 'tr:TR:1' } }, { author: { id: '2', name: 'en:US:2' } }],
    });
  });

  it('coalesceFetchKey distinguishes resolveToWrite Fetches that differ only in clientFieldNode args', () => {
    // Reachable after plan transforms / Parallel exact-dedup: same remote root
    // field, same responseKey + argsFromFieldArgs map, different client args
    // (executor reads values from clientFieldNode, not the map alone).
    type FetchNode = Extract<PlanDraftNode, { kind: 'Fetch' }>;
    const subschema = { name: 'authors' } as any;
    const rootField: import('graphql').FieldNode = {
      kind: Kind.FIELD,
      name: { kind: Kind.NAME, value: 'authors' },
    };
    const emptySelectionSet: import('graphql').SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [],
    };
    const baseWrite = {
      responseKey: 'author',
      argsFromFieldArgs: { ids: 'id' },
      resultPath: undefined as string | undefined,
      operation: OperationTypeNode.QUERY,
    };
    const fieldA = (
      parse(/* GraphQL */ `
        {
          author(id: "1") {
            id
          }
        }
      `).definitions[0] as any
    ).selectionSet.selections[0];
    const fieldB = (
      parse(/* GraphQL */ `
        {
          author(id: "2") {
            id
          }
        }
      `).definitions[0] as any
    ).selectionSet.selections[0];
    const fetchA = {
      kind: 'Fetch' as const,
      subschema,
      rootField,
      selectionSet: emptySelectionSet,
      flattenPaths: [['books']],
      parentTypeName: 'Book',
      resolveToWrite: { ...baseWrite, clientFieldNode: fieldA },
    } satisfies FetchNode;
    const fetchB = {
      kind: 'Fetch' as const,
      subschema,
      rootField,
      selectionSet: emptySelectionSet,
      flattenPaths: [['books']],
      parentTypeName: 'Book',
      resolveToWrite: { ...baseWrite, clientFieldNode: fieldB },
    } satisfies FetchNode;
    expect(coalesceFetchKey(fetchA)).not.toEqual(coalesceFetchKey(fetchB));
    expect(coalesceFetchKey(fetchA)).toEqual(
      coalesceFetchKey({
        ...fetchA,
        resolveToWrite: { ...fetchA.resolveToWrite, clientFieldNode: fieldA },
      }),
    );
  });

  it('localFieldNodeContractKey distinguishes resolveToWrite nodes that differ only in sourceArgTemplates', () => {
    // Overlapping Node/Book local nodes can share responseKey + remote root field
    // + argsFrom* maps while carrying different literal/context templates.
    // Merge identity must keep them apart or mergeLocalFieldNodes discards the
    // incoming template map before coalesceFetchKey can recover it.
    type FetchNode = Extract<PlanDraftNode, { kind: 'Fetch' }>;
    const subschema = { name: 'items' } as any;
    const rootField: import('graphql').FieldNode = {
      kind: Kind.FIELD,
      name: { kind: Kind.NAME, value: 'itemById' },
    };
    const emptySelectionSet: import('graphql').SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [],
    };
    const clientField = (
      parse(/* GraphQL */ `
        {
          item {
            key
          }
        }
      `).definitions[0] as any
    ).selectionSet.selections[0];
    const base = {
      kind: 'Fetch' as const,
      subschema,
      rootField,
      selectionSet: emptySelectionSet,
      flattenPaths: [['node']],
      parentTypeName: 'Node',
      resolveToWrite: {
        responseKey: 'item',
        clientFieldNode: clientField,
        operation: OperationTypeNode.QUERY,
      },
    } satisfies FetchNode;
    const withLocale = {
      ...base,
      resolveToWrite: {
        ...base.resolveToWrite,
        sourceArgTemplates: { id: '{root.id}', locale: '{context.locale}' },
      },
    } satisfies FetchNode;
    const withLiteral = {
      ...base,
      resolveToWrite: {
        ...base.resolveToWrite,
        sourceArgTemplates: { id: '{root.id}', locale: 'en' },
      },
    } satisfies FetchNode;
    expect(localFieldNodeContractKey(withLocale)).not.toEqual(
      localFieldNodeContractKey(withLiteral),
    );
    expect(localFieldNodeContractKey(withLocale)).toEqual(
      localFieldNodeContractKey({
        ...withLocale,
        resolveToWrite: {
          ...withLocale.resolveToWrite,
          sourceArgTemplates: { id: '{root.id}', locale: '{context.locale}' },
        },
      }),
    );
  });

  it('plans @resolveTo with dotted {root.a.b} sourceArgs as Fetch + resolveToWrite', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Query {
          complexData(id: String!): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) => ({ key: `from:${id}` }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          account: TargetAccount
          complexDataItem: Item
        }
        type TargetAccount {
          id: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 'full', account: { id: 'acc1' } }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const targetType = schema.getType('Target') as any;
    const field = targetType.getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { id: '{root.account.id}' },
          },
        ],
      },
    };

    const document = parse(/* GraphQL */ `
      {
        targets {
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const findResolveToFetch = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') return n;
      if (n.continue) {
        const c = findResolveToFetch(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findResolveToFetch(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findResolveToFetch(planTree(plan));
    expect(node).toBeTruthy();
    expect(node.kind).toBe('Fetch');
    expect(node.resolveToWrite.argsFromParent).toEqual({ id: 'account.id' });
    expect(node.resolveToWrite.sourceArgTemplates).toBeUndefined();
    expect(node.resolveToWrite.sourceArgsJsonSelection).toMatch(/\$this\.account\.id/);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ complexDataItem: { key: 'from:acc1' } }],
    });
  });

  it('plans bracket / JSON-pointer {root…} sourceArgs as Fetch + resolveToWrite', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Query {
          complexData(id: String!): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) => ({ key: `from:${id}` }),
        },
      },
    });
    const cases: Array<{
      sourceArgs: Record<string, string>;
      parent: Record<string, any>;
      expectedKey: string;
      expectedParentPath: string;
    }> = [
      {
        sourceArgs: { id: '{root.accountIds[0]}' },
        parent: { accountIds: ['a0', 'a1'] },
        expectedKey: 'from:a0',
        expectedParentPath: 'accountIds',
      },
      {
        sourceArgs: { id: '{root.account#/id}' },
        parent: { account: { id: 'ptr1' } },
        expectedKey: 'from:ptr1',
        // JSON-pointer tail becomes a nested GraphQL selection (`account { id }`).
        expectedParentPath: 'account.id',
      },
      // Unquoted initial-bracket + whole-root pointer (Copilot #9919).
      {
        sourceArgs: { id: '{root[id]}' },
        parent: { id: 'br1' },
        expectedKey: 'from:br1',
        expectedParentPath: 'id',
      },
      {
        sourceArgs: { id: '{root#/id}' },
        parent: { id: 'wr1' },
        expectedKey: 'from:wr1',
        expectedParentPath: 'id',
      },
    ];
    for (const { sourceArgs, parent, expectedKey, expectedParentPath } of cases) {
      const schema = stitchSchemas({
        subschemas: [
          {
            name: 'Subgraph1',
            schema: source,
            executor: createDefaultExecutor(source),
          },
        ],
        typeDefs: /* GraphQL */ `
          type Target {
            id: String
            accountIds: [String]
            account: Account
            complexDataItem: Item
          }
          type Account {
            id: String
          }
          type Item {
            key: String
          }
          extend type Query {
            targets: [Target]
          }
        `,
        resolvers: {
          Query: {
            targets: () => [parent],
          },
          Target: {
            complexDataItem: () => null,
          },
        },
      });
      const field = (schema.getType('Target') as any).getFields().complexDataItem;
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'Subgraph1',
              sourceTypeName: 'Query',
              sourceFieldName: 'complexData',
              sourceArgs,
            },
          ],
        },
      };
      const document = parse(/* GraphQL */ `
        {
          targets {
            complexDataItem {
              key
            }
          }
        }
      `);
      const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
      const findComplex = (n: any): any => {
        if (!n) return null;
        if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') {
          return n;
        }
        if (n.continue) {
          const c = findComplex(n.continue);
          if (c) return c;
        }
        if (n.nodes) {
          for (const c of n.nodes) {
            const f = findComplex(c);
            if (f) return f;
          }
        }
        return null;
      };
      const node = findComplex(planTree(plan));
      expect(node?.kind).toBe('Fetch');
      // Pure placeholders compile to JSONSelection; JSON pointers stay classic.
      if (String(Object.values(sourceArgs)[0]).includes('#')) {
        expect(node.resolveToWrite.sourceArgTemplates).toEqual(sourceArgs);
        expect(node.resolveToWrite.sourceArgsJsonSelection).toBeUndefined();
      } else {
        expect(node.resolveToWrite.sourceArgTemplates).toBeUndefined();
        expect(node.resolveToWrite.sourceArgsJsonSelection).toMatch(/\$this/);
      }
      expect(node.resolveToWrite.argsFromParent).toEqual({ id: expectedParentPath });

      const executor = getBackboneExecutorBySchema(schema);
      const result = await exec(executor, { document, context: {} });
      expect(result.errors).toBeUndefined();
      expect(result.data).toEqual({
        targets: [{ complexDataItem: { key: expectedKey } }],
      });
    }
  });

  it('plans quoted-bracket root paths as Fetch with field-path deps', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Query {
          complexData(id: String): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id?: string }) => ({ key: `from:${id ?? 'none'}` }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          complexDataItem: Item
        }
        type Item {
          key: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 't1' }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { id: "{root['id']}" },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findComplex = (n: any): any => {
      if (!n) return null;
      if (
        (n.kind === 'Island' || n.kind === 'Fetch') &&
        (n.fieldNode?.name?.value === 'complexDataItem' ||
          n.resolveToWrite?.responseKey === 'complexDataItem')
      ) {
        return n;
      }
      if (n.continue) {
        const c = findComplex(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findComplex(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findComplex(planTree(plan));
    expect(node?.kind).toBe('Fetch');
    expect(node.resolveToWrite.argsFromParent).toEqual({ id: 'id' });
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ complexDataItem: { key: 'from:t1' } }],
    });
  });

  it('plans numeric dotted destinations as Fetch with array deepSetPath', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        input IdsInput {
          ids: [ID!]
        }
        type Query {
          byIds(input: IdsInput!): Item
        }
      `,
      resolvers: {
        Query: {
          byIds: (_: unknown, { input }: { input: { ids: string[] } }) => ({
            key: `ids:${input.ids.join(',')}`,
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          complexDataItem: Item
        }
        type Item {
          key: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 't1' }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'byIds',
            sourceArgs: { 'input.ids.0': '{root.id}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findComplex = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') {
        return n;
      }
      if (n.continue) {
        const c = findComplex(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findComplex(c);
          if (f) return f;
        }
      }
      return null;
    };
    expect(findComplex(planTree(plan))?.kind).toBe('Fetch');
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ complexDataItem: { key: 'ids:t1' } }],
    });
  });

  it('keeps scalar JSON-pointer {root.meta#/foo} deps on parent field only', () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Query {
          complexData(id: String!): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) => ({ key: `from:${id}` }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar JSON
        type Target {
          meta: JSON
          complexDataItem: Item
        }
        type Item {
          key: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ meta: { foo: 'm1' } }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { id: '{root.meta#/foo}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findComplex = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') {
        return n;
      }
      if (n.continue) {
        const c = findComplex(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findComplex(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findComplex(planTree(plan));
    expect(node?.kind).toBe('Fetch');
    // Scalar parent: inject/coalesce on `meta` only (not `meta.foo`).
    expect(node.resolveToWrite.argsFromParent).toEqual({ id: 'meta' });
  });

  // Literal `%` in a JSON-pointer token must not use decodeURIComponent (URIError).
  it('plans scalar JSON-pointer with literal % without URI decoding', () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Query {
          complexData(id: String!): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) => ({ key: `from:${id}` }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        scalar JSON
        type Target {
          meta: JSON
          complexDataItem: Item
        }
        type Item {
          key: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ meta: { 'rate%': 'r1' } }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { id: '{root.meta#/rate%}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          complexDataItem {
            key
          }
        }
      }
    `);
    expect(() =>
      buildQueryPlan(schema, document.definitions[0] as any, {}, undefined),
    ).not.toThrow();
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findComplex = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') {
        return n;
      }
      if (n.continue) {
        const c = findComplex(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findComplex(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findComplex(planTree(plan));
    expect(node?.kind).toBe('Fetch');
    expect(node.resolveToWrite.argsFromParent).toEqual({ id: 'meta' });
  });

  it('plans union JSON-pointer {root.account#/id} as Fetch with parent-only deps', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Query {
          complexData(id: String!): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) => ({ key: `from:${id}` }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        union Account = PersonalAccount
        type PersonalAccount {
          id: String
        }
        type Target {
          account: Account
          complexDataItem: Item
        }
        type Item {
          key: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ account: { id: 'a1', __typename: 'PersonalAccount' } }],
        },
        Account: {
          __resolveType: () => 'PersonalAccount',
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { id: '{root.account#/id}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          account {
            ... on PersonalAccount {
              id
            }
          }
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findComplex = (n: any): any => {
      if (!n) return null;
      if (
        (n.kind === 'Island' || n.kind === 'Fetch') &&
        (n.fieldNode?.name?.value === 'complexDataItem' ||
          n.resolveToWrite?.responseKey === 'complexDataItem')
      ) {
        return n;
      }
      if (n.continue) {
        const c = findComplex(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findComplex(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findComplex(planTree(plan));
    expect(node?.kind).toBe('Fetch');
    // Union pointer: parent-only dep (`account`); interpolator applies `#/id`.
    expect(node.resolveToWrite.argsFromParent).toEqual({ id: 'account' });
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [
        {
          account: { id: 'a1' },
          complexDataItem: { key: 'from:a1' },
        },
      ],
    });
  });

  it('injects valueKeyField under result path inside sourceSelectionSet', () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String
        }
        type Wrapper {
          items: [Author]
          id: ID
        }
        type Query {
          authors(ids: [ID!]!): Wrapper
        }
      `,
      resolvers: {
        Query: {
          authors: () => ({ items: [], id: 'wrap' }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Book {
          authorId: ID
          author: Author
        }
        type Author {
          id: ID!
          name: String
        }
        extend type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ authorId: 'a1' }],
        },
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keysArg: 'ids',
            keyField: 'authorId',
            result: 'items',
            valueKeyField: 'id',
            sourceSelectionSet: '{ items { name } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBatch = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') {
        return n;
      }
      if (n.continue) {
        const c = findBatch(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBatch(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findBatch(planTree(plan));
    expect(node?.kind).toBe('BatchFetch');
    const printed = print(node.resolveToBatch.rootField.selectionSet).replace(/\s+/g, ' ');
    // Key under items, not as a sibling of items on the wrapper.
    expect(printed).toMatch(/items\s*\{\s*(?:name\s+id|id\s+name)\s*\}/);
    expect(printed).not.toMatch(/\}\s*id\b/);
  });

  // valueKeyField must land inside concrete fragments in sourceSelectionSet
  // (interface remotes strip undeclared sibling key fields).
  it('injects valueKeyField inside sourceSelectionSet concrete-type fragments', async () => {
    const seenIds: string[] = [];
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Person {
          name: String
        }
        type Author implements Person {
          id: ID!
          name: String
        }
        type Query {
          people(ids: [ID!]!): [Person]
        }
      `,
      resolvers: {
        Query: {
          people: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => {
              seenIds.push(id);
              return { __typename: 'Author', id, name: `A:${id}` };
            }),
        },
        Person: {
          __resolveType: () => 'Author',
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Book {
          authorId: ID
          author: Author
        }
        type Author {
          id: ID!
          name: String
        }
        extend type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ authorId: 'a1' }, { authorId: 'a2' }],
        },
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'people',
            keysArg: 'ids',
            keyField: 'authorId',
            valueKeyField: 'id',
            sourceSelectionSet: '{ ... on Author { name } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBatch = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') {
        return n;
      }
      if (n.continue) {
        const c = findBatch(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBatch(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findBatch(planTree(plan));
    expect(node?.kind).toBe('BatchFetch');
    const printed = print(node.resolveToBatch.rootField.selectionSet).replace(/\s+/g, ' ');
    expect(printed).toMatch(/\.\.\.\s*on\s+Author\s*\{\s*(?:name\s+id|id\s+name)\s*\}/);
    // Must not leave a sibling `id` outside the fragment.
    expect(printed).not.toMatch(/\}\s*id\b/);
    expect(printed).not.toMatch(/\bid\s+\.\.\./);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [{ author: { name: 'A:a1' } }, { author: { name: 'A:a2' } }],
    });
  });

  it('preserves mixed named+integer deepSet destinations as an object', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        scalar JSON
        type Item {
          key: String
        }
        type Query {
          byPayload(payload: JSON!): Item
        }
      `,
      resolvers: {
        Query: {
          byPayload: (_: unknown, { payload }: { payload: Record<string, any> }) => ({
            key: `p:${payload['01']}:${payload['0']}`,
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          a: String
          b: String
          complexDataItem: Item
        }
        type Item {
          key: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ a: 'named', b: 'idx' }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'byPayload',
            // Leading zero is not an integer-string segment; `0` is. Mixed
            // destinations must keep both keys on one object.
            sourceArgs: {
              'payload.01': '{root.a}',
              'payload.0': '{root.b}',
            },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          complexDataItem {
            key
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ complexDataItem: { key: 'p:named:idx' } }],
    });
  });

  it('sets info.path.typename from gateway parent on resolveToWrite interpolation', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Query {
          complexData(id: String!): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) => ({ key: `from:${id}` }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          complexDataItem: Item
        }
        type Item {
          key: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 't1' }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { id: '{info.path.typename}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          complexDataItem {
            key
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ complexDataItem: { key: 'from:Target' } }],
    });
  });

  it('does not pass gateway returnType into resolveToWrite delegateToSchema', async () => {
    // High-prio Copilot: gateway String + remote object + resultPath must not
    // coerce the wrapper as String before extraction.
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Wrapper {
          label: String
        }
        type Query {
          wrap(id: String!): Wrapper
        }
      `,
      resolvers: {
        Query: {
          wrap: (_: unknown, { id }: { id: string }) => ({ label: `L:${id}` }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          label: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 't1' }],
        },
        Target: {
          label: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().label;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'wrap',
            sourceArgs: { id: '{root.id}' },
            result: 'label',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          label
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ label: 'L:t1' }],
    });
  });

  it('injects valueKeyField inside resultType fragment before wrapping result', () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        union Person = Author
        type Author {
          id: ID!
          name: String
        }
        type Query {
          people(ids: [ID!]!): [Person]
        }
      `,
      resolvers: {
        Query: {
          people: () => [],
        },
        Person: {
          __resolveType: () => 'Author',
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Book {
          authorId: ID
          author: Author
        }
        type Author {
          id: ID!
          name: String
        }
        extend type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ authorId: 'a1' }],
        },
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'people',
            keysArg: 'ids',
            keyField: 'authorId',
            resultType: 'Author',
            valueKeyField: 'id',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBatch = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') {
        return n;
      }
      if (n.continue) {
        const c = findBatch(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBatch(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findBatch(planTree(plan));
    expect(node?.kind).toBe('BatchFetch');
    const printed = print(node.resolveToBatch.rootField.selectionSet);
    // Key must live inside `... on Author`, not as a sibling of the fragment.
    expect(printed.replace(/\s+/g, ' ')).toMatch(
      /\.\.\.\s*on\s+Author\s*\{\s*(?:name\s+id|id\s+name)\s*\}/,
    );
    expect(printed.replace(/\s+/g, ' ')).not.toMatch(/\.\.\.\s*on\s+Author\s*\{[^}]*\}\s*id\b/);
  });

  it('waits on descendant Fetch before dotted {root.account.num} resolveToWrite', async () => {
    const targets = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Account {
          id: ID!
        }
        type Target {
          id: ID!
          account: Account
        }
        type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          // Account stub is merge-key only; num is hydrated by Accounts.
          targets: () => [{ id: 't1', account: { id: 'acc1' } }],
        },
      },
    });
    const accounts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Account {
          id: ID!
          num: String
        }
        type Query {
          account(id: ID!): Account
        }
      `,
      resolvers: {
        Query: {
          account: (_: unknown, { id }: { id: string }) => ({ id, num: `n-${id}` }),
        },
      },
    });
    const items = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Query {
          complexData(id: String!): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) => ({ key: `from:${id}` }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Targets',
          schema: targets,
          executor: createDefaultExecutor(targets),
        },
        {
          name: 'Accounts',
          schema: accounts,
          executor: createDefaultExecutor(accounts),
          merge: {
            Account: {
              selectionSet: '{ id }',
              fieldName: 'account',
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
        {
          name: 'Items',
          schema: items,
          executor: createDefaultExecutor(items),
        },
      ],
      typeDefs: /* GraphQL */ `
        extend type Target {
          complexDataItem: Item
        }
        type Item {
          key: String
        }
      `,
      resolvers: {
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Items',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { id: '{root.account.num}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          account {
            num
          }
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBy(c, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const resolveFetch = findBy(
      planTree(plan),
      n => n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem',
    );
    const accountFetch = findBy(
      planTree(plan),
      n => n.kind === 'Fetch' && n.entityTypeName === 'Account',
    );
    expect(resolveFetch).toBeTruthy();
    expect(accountFetch).toBeTruthy();
    expect(resolveFetch.resolveToWrite.sourceArgTemplates).toBeUndefined();
    expect(resolveFetch.resolveToWrite.sourceArgsJsonSelection).toMatch(/\$this\.account\.num/);
    // Descendant Account enrichment must complete before this node.
    expect(resolveFetch.dependsOn).toEqual(expect.arrayContaining([accountFetch.id]));

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ account: { num: 'n-acc1' }, complexDataItem: { key: 'from:n-acc1' } }],
    });
  });

  it('waits on nested resolveToWrite before dotted {root.account.num} consumer', async () => {
    // Provider is itself resolveToWrite at targets.account (responseKey num),
    // not an ordinary entity Fetch — dependsOn must still order it first.
    const targets = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Account {
          id: ID!
        }
        type Target {
          id: ID!
          account: Account
        }
        type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 't1', account: { id: 'acc1' } }],
        },
      },
    });
    const nums = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          accountNum(id: ID!): String
        }
      `,
      resolvers: {
        Query: {
          accountNum: (_: unknown, { id }: { id: string }) => `n-${id}`,
        },
      },
    });
    const items = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Query {
          complexData(id: String!): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) => ({ key: `from:${id}` }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Targets',
          schema: targets,
          executor: createDefaultExecutor(targets),
        },
        {
          name: 'Nums',
          schema: nums,
          executor: createDefaultExecutor(nums),
        },
        {
          name: 'Items',
          schema: items,
          executor: createDefaultExecutor(items),
        },
      ],
      typeDefs: /* GraphQL */ `
        extend type Account {
          num: String
        }
        extend type Target {
          complexDataItem: Item
        }
        type Item {
          key: String
        }
      `,
      resolvers: {
        Account: {
          num: () => null,
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const accountNumField = (schema.getType('Account') as any).getFields().num;
    accountNumField.extensions = {
      ...accountNumField.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Nums',
            sourceTypeName: 'Query',
            sourceFieldName: 'accountNum',
            sourceArgs: { id: '{root.id}' },
          },
        ],
      },
    };
    const complexField = (schema.getType('Target') as any).getFields().complexDataItem;
    complexField.extensions = {
      ...complexField.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Items',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { id: '{root.account.num}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          account {
            id
            num
          }
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBy(c, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const numFetch = findBy(
      planTree(plan),
      n => n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'num',
    );
    const resolveFetch = findBy(
      planTree(plan),
      n => n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem',
    );
    expect(numFetch).toBeTruthy();
    expect(resolveFetch).toBeTruthy();
    expect(resolveFetch.resolveToWrite.sourceArgTemplates).toBeUndefined();
    expect(resolveFetch.resolveToWrite.sourceArgsJsonSelection).toMatch(/\$this\.account\.num/);
    expect(resolveFetch.dependsOn).toEqual(expect.arrayContaining([numFetch.id]));

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [
        { account: { id: 'acc1', num: 'n-acc1' }, complexDataItem: { key: 'from:n-acc1' } },
      ],
    });
  });

  it('plans @resolveTo with {context.*} / literal sourceArgs as Fetch + resolveToWrite', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Query {
          complexData(id: String!, locale: String, label: String): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (
            _: unknown,
            { id, locale, label }: { id: string; locale?: string; label?: string },
          ) => ({ key: `${id}:${locale}:${label}` }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          complexDataItem: Item
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 'full' }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const targetType = schema.getType('Target') as any;
    const field = targetType.getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: {
              id: '{root.id}',
              locale: '{context.locale}',
              label: 'static',
            },
          },
        ],
      },
    };

    const document = parse(/* GraphQL */ `
      {
        targets {
          id
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const findResolveToFetch = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') return n;
      if (n.continue) {
        const c = findResolveToFetch(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findResolveToFetch(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findResolveToFetch(planTree(plan));
    expect(node).toBeTruthy();
    expect(node.kind).toBe('Fetch');
    expect(node.resolveToWrite.argsFromParent).toEqual({ id: 'id' });
    // Scalar literal `label: 'static'` keeps the classic interpolator path.
    expect(node.resolveToWrite.sourceArgsJsonSelection).toBeUndefined();
    expect(node.resolveToWrite.sourceArgTemplates).toEqual({
      id: '{root.id}',
      locale: '{context.locale}',
      label: 'static',
    });

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: { locale: 'tr-TR' } });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ id: 'full', complexDataItem: { key: 'full:tr-TR:static' } }],
    });
  });

  it('plans bare {root} and {info.*} sourceArgs as Fetch + resolveToWrite', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        input TargetPayload {
          id: String
        }
        type Query {
          complexData(payload: TargetPayload, field: String): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (
            _: unknown,
            { payload, field }: { payload?: { id?: string }; field?: string },
          ) => {
            if (field != null) {
              return { key: `field:${field}` };
            }
            return { key: `payload:${payload?.id ?? 'none'}` };
          },
        },
      },
    });
    const cases: Array<{
      sourceArgs: Record<string, string>;
      expectedKey: string;
    }> = [
      { sourceArgs: { payload: '{root}' }, expectedKey: 'payload:full' },
      { sourceArgs: { field: '{info.fieldName}' }, expectedKey: 'field:complexDataItem' },
    ];
    for (const { sourceArgs, expectedKey } of cases) {
      const schema = stitchSchemas({
        subschemas: [
          {
            name: 'Subgraph1',
            schema: source,
            executor: createDefaultExecutor(source),
          },
        ],
        typeDefs: /* GraphQL */ `
          type Target {
            id: String
            complexDataItem: Item
          }
          type Item {
            key: String
          }
          extend type Query {
            targets: [Target]
          }
        `,
        resolvers: {
          Query: {
            targets: () => [{ id: 'full' }],
          },
          Target: {
            complexDataItem: () => null,
          },
        },
      });
      const field = (schema.getType('Target') as any).getFields().complexDataItem;
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'Subgraph1',
              sourceTypeName: 'Query',
              sourceFieldName: 'complexData',
              sourceArgs,
            },
          ],
        },
      };
      const document = parse(/* GraphQL */ `
        {
          targets {
            complexDataItem {
              key
            }
          }
        }
      `);
      const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
      const findComplex = (n: any): any => {
        if (!n) return null;
        if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') {
          return n;
        }
        if (n.continue) {
          const c = findComplex(n.continue);
          if (c) return c;
        }
        if (n.nodes) {
          for (const c of n.nodes) {
            const f = findComplex(c);
            if (f) return f;
          }
        }
        return null;
      };
      const node = findComplex(planTree(plan));
      expect(node?.kind).toBe('Fetch');
      if (String(Object.values(sourceArgs)[0]).includes('info')) {
        expect(node.resolveToWrite.sourceArgTemplates).toEqual(sourceArgs);
        expect(node.resolveToWrite.sourceArgsJsonSelection).toBeUndefined();
      } else {
        expect(node.resolveToWrite.sourceArgTemplates).toBeUndefined();
        expect(node.resolveToWrite.sourceArgsJsonSelection).toMatch(/\$this/);
      }

      const executor = getBackboneExecutorBySchema(schema);
      const result = await exec(executor, { document, context: {} });
      expect(result.errors).toBeUndefined();
      expect(result.data).toEqual({
        targets: [{ complexDataItem: { key: expectedKey } }],
      });
    }
  });

  it('plans @resolveTo with dotted destination sourceArgs as Fetch + resolveToWrite', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        input ComplexInput {
          id: String!
        }
        type Query {
          complexData(input: ComplexInput!): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { input }: { input: { id: string } }) => ({
            key: `from:${input.id}`,
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          complexDataItem: Item
        }
        type Item {
          key: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 'full' }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { 'input.id': '{root.id}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findComplex = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') {
        return n;
      }
      if (n.continue) {
        const c = findComplex(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findComplex(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findComplex(planTree(plan));
    expect(node?.kind).toBe('Fetch');
    expect(node.resolveToWrite.sourceArgTemplates).toBeUndefined();
    expect(node.resolveToWrite.sourceArgsJsonSelection).toMatch(/input:\s*\{\s*id:\s*\$this\.id/);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ complexDataItem: { key: 'from:full' } }],
    });
  });

  it('plans @resolveTo with nested object sourceArgs as Fetch + resolveToWrite', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        input ComplexInput {
          id: String!
        }
        type Query {
          complexData(input: ComplexInput!): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { input }: { input: { id: string } }) => ({
            key: `nested:${input.id}`,
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          complexDataItem: Item
        }
        type Item {
          key: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 'full' }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { input: { id: '{root.id}' } },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findComplex = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') {
        return n;
      }
      if (n.continue) {
        const c = findComplex(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findComplex(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findComplex(planTree(plan));
    expect(node?.kind).toBe('Fetch');
    expect(node.resolveToWrite.sourceArgTemplates).toBeUndefined();
    expect(node.resolveToWrite.sourceArgsJsonSelection).toMatch(/input:\s*\{\s*id:\s*\$this\.id/);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ complexDataItem: { key: 'nested:full' } }],
    });
  });

  it('plans @resolveTo with sourceSelectionSet as Fetch + resolveToWrite', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Bundle {
          items: [Item]
        }
        type Query {
          complexData(id: String!): Bundle
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) => ({
            items: [{ key: `sel:${id}` }],
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          complexDataItem: Item
        }
        type Item {
          key: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 'full' }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { id: '{root.id}' },
            result: 'items[0]',
            sourceSelectionSet: '{ items { key } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          complexDataItem {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findComplex = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') {
        return n;
      }
      if (n.continue) {
        const c = findComplex(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findComplex(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findComplex(planTree(plan));
    expect(node?.kind).toBe('Fetch');
    expect(node.resolveToWrite.resultPath).toBe('items[0]');
    expect(print(node.selectionSet)).toContain('items');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ complexDataItem: { key: 'sel:full' } }],
    });
  });

  it('plans @resolveTo mutation against custom-named mutation root', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type RootMutation {
          writeItem(id: String!): Item
        }
        type Query {
          _empty: String
        }
        schema {
          query: Query
          mutation: RootMutation
        }
      `,
      resolvers: {
        RootMutation: {
          writeItem: (_: unknown, { id }: { id: string }) => ({ key: id }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          written: Item
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 'x' }],
        },
        Target: {
          written: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().written;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'RootMutation',
            sourceFieldName: 'writeItem',
            sourceArgs: { id: '{root.id}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          written {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findWrite = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'written') return n;
      if (n.continue) {
        const c = findWrite(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findWrite(c);
          if (f) return f;
        }
      }
      return null;
    };
    const fetch = findWrite(planTree(plan));
    expect(fetch).toBeTruthy();
    expect(fetch.resolveToWrite.operation).toBe('mutation');
  });

  it('resolveToWrite list-projects resultPath over array payloads', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Row {
          item: Item
        }
        type Query {
          rows: [Row]
        }
      `,
      resolvers: {
        Query: {
          rows: () => [{ item: { key: 'a' } }, { item: { key: 'b' } }],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          items: [Item]
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: '1' }],
        },
        Target: {
          items: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().items;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'rows',
            result: 'item',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          items {
            key
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ items: [{ key: 'a' }, { key: 'b' }] }],
    });
  });

  it('coerces projected enum list items via resultPath (not whole-array parseValue)', async () => {
    // Raw executor returns wire enum names inside a wrapper. resultPath projects
    // `[Status]` — coerce must recurse list wrappers or parseValue fails and
    // LOCAL_ROOT_LEAF keeps wire strings that serialize to null.
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        enum Status {
          READY
          DONE
        }
        type Bundle {
          statuses: [Status]
        }
        type Query {
          bundle: Bundle
        }
      `,
      resolvers: {
        Status: {
          READY: 1,
          DONE: 2,
        },
        Query: {
          bundle: () => ({ statuses: [1, 2] }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          // Wire JSON — nested leaves are not gateway-parseValue'd.
          executor: (async () => ({
            data: { bundle: { statuses: ['READY', 'DONE'] } },
          })) as any,
        },
      ],
      typeDefs: /* GraphQL */ `
        enum Status {
          READY
          DONE
        }
        extend type Query {
          statuses: [Status]
        }
      `,
      resolvers: {
        Status: {
          READY: 1,
          DONE: 2,
        },
        Query: {
          statuses: () => null,
        },
      },
    });
    const field = (schema.getType('Query') as any).getFields().statuses;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'bundle',
            result: 'statuses',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        statuses
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ statuses: ['READY', 'DONE'] });
  });

  it('resolveToWrite root {root.*} reads GraphQL rootValue', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Query {
          complexData(id: String!): Item
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) => ({ key: id }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        extend type Query {
          fromRoot: Item
        }
      `,
      resolvers: {
        Query: {
          fromRoot: () => null,
        },
      },
    });
    const field = (schema.getType('Query') as any).getFields().fromRoot;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { id: '{root.id}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        fromRoot {
          key
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findRoot = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'fromRoot') return n;
      if (n.continue) {
        const c = findRoot(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findRoot(c);
          if (f) return f;
        }
      }
      return null;
    };
    // Root locals normally Island; when resolveToWrite qualifies, Fetch with [[]].
    const fetch = findRoot(planTree(plan));
    expect(fetch?.kind).toBe('Fetch');
    expect(fetch.flattenPaths).toEqual([[]]);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, {
      document,
      context: {},
      rootValue: { id: 'from-root' },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ fromRoot: { key: 'from-root' } });
  });

  it('merges overlapping fragment selections on the same resolveToWrite field', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          author(id: ID!): Author
        }
      `,
      resolvers: {
        Query: {
          author: () => ({ id: '1', name: 'Ada' }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Container {
          id: ID!
          author: Author
        }
        extend type Query {
          container: Container
        }
      `,
      resolvers: {
        Query: {
          container: () => ({ id: 'c1' }),
        },
        Container: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Container') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'author',
            sourceArgs: { id: '{root.id}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        container {
          ... on Container {
            author {
              id
            }
          }
          ... on Container {
            author {
              name
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findAuthors = (n: any, acc: any[] = []): any[] => {
      if (!n) return acc;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'author') acc.push(n);
      if (n.continue) findAuthors(n.continue, acc);
      if (n.nodes) for (const c of n.nodes) findAuthors(c, acc);
      if (n.kind === 'Condition') {
        if (n.ifClause) findAuthors(n.ifClause, acc);
        if (n.elseClause) findAuthors(n.elseClause, acc);
      }
      return acc;
    };
    expect(findAuthors(planTree(plan))).toHaveLength(1);
    const printed = print(findAuthors(planTree(plan))[0].rootField.selectionSet);
    expect(printed).toContain('id');
    expect(printed).toContain('name');
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      container: { author: { id: '1', name: 'Ada' } },
    });
  });

  it('keeps partially overlapping interface nodes separate (OnlyB not dropped)', async () => {
    // Alpha ← OnlyA, Shared; Beta ← Shared, OnlyB. Sharing Shared must not
    // merge Alpha+Beta into one node that keeps only Alpha (OnlyB would skip).
    // Parent list is [Node] so continue plans nested Alpha/Beta local Islands.
    const schema = stitchSchemas({
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
        }
        interface Alpha {
          id: ID!
          tag: String
        }
        interface Beta {
          id: ID!
          tag: String
        }
        type OnlyA implements Node & Alpha {
          id: ID!
          tag: String
        }
        type Shared implements Node & Alpha & Beta {
          id: ID!
          tag: String
        }
        type OnlyB implements Node & Beta {
          id: ID!
          tag: String
        }
        type Query {
          items: [Node]
        }
      `,
      resolvers: {
        Query: {
          items: () => [
            { __typename: 'OnlyA', id: 'a', tag: 'from-a' },
            { __typename: 'Shared', id: 's', tag: 'from-s' },
            { __typename: 'OnlyB', id: 'b', tag: 'from-b' },
          ],
        },
        Node: { __resolveType: (o: { __typename: string }) => o.__typename },
        Alpha: { __resolveType: (o: { __typename: string }) => o.__typename },
        Beta: { __resolveType: (o: { __typename: string }) => o.__typename },
      },
    });
    const document = parse(/* GraphQL */ `
      {
        items {
          ... on Alpha {
            id
            tag
          }
          ... on Beta {
            id
            tag
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findTagNodes = (n: any, acc: any[] = []): any[] => {
      if (!n) return acc;
      if (
        (n.kind === 'Island' || (n.kind === 'Fetch' && n.resolveToWrite)) &&
        (n.fieldNode?.name?.value === 'tag' || n.resolveToWrite?.responseKey === 'tag')
      ) {
        acc.push(n);
      }
      if (n.continue) findTagNodes(n.continue, acc);
      if (n.nodes) for (const c of n.nodes) findTagNodes(c, acc);
      return acc;
    };
    const tagNodes = findTagNodes(planTree(plan));
    const parentTypes = new Set(tagNodes.map(h => h.parentTypeName));
    expect(parentTypes.has('Alpha')).toBe(true);
    expect(parentTypes.has('Beta')).toBe(true);
    expect(tagNodes.length).toBeGreaterThanOrEqual(2);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      items: [
        { id: 'a', tag: 'from-a' },
        { id: 's', tag: 'from-s' },
        { id: 'b', tag: 'from-b' },
      ],
    });
  });

  it('merges composite resolveToWrite + Island selections for Shared overlapping interfaces', async () => {
    // Alpha.author is @resolveTo (Fetch); Beta.author is a local Island resolver.
    // Shared implements both — dual-write must merge both write paths into one
    // author object ({ id } from resolveToWrite + { name } from Island).
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          author(id: ID!): Author
        }
      `,
      resolvers: {
        Query: {
          author: (_: unknown, { id }: { id: string }) => ({
            id,
            name: `Remote-${id}`,
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [{ name: 'authors', schema: authors, executor: createDefaultExecutor(authors) }],
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
        }
        interface Alpha {
          id: ID!
          authorId: ID!
          author: Author
        }
        interface Beta {
          id: ID!
          authorId: ID!
          author: Author
        }
        type OnlyA implements Node & Alpha {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Shared implements Node & Alpha & Beta {
          id: ID!
          authorId: ID!
          author: Author
        }
        type OnlyB implements Node & Beta {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          items: [Node]
        }
      `,
      resolvers: {
        Query: {
          items: () => [
            { __typename: 'OnlyA', id: 'a', authorId: '1' },
            { __typename: 'Shared', id: 's', authorId: '2' },
            { __typename: 'OnlyB', id: 'b', authorId: '3' },
          ],
        },
        Node: { __resolveType: (o: { __typename: string }) => o.__typename },
        Alpha: { __resolveType: (o: { __typename: string }) => o.__typename },
        Beta: {
          __resolveType: (o: { __typename: string }) => o.__typename,
          // Island write path for Beta selections (and Shared when Beta node runs).
          author: (root: { authorId: string }) => ({ name: `Island-${root.authorId}` }),
        },
        OnlyA: { author: () => null },
        Shared: {
          author: (root: { authorId: string }) => ({ name: `Island-${root.authorId}` }),
        },
        OnlyB: {
          author: (root: { authorId: string }) => ({ name: `Island-${root.authorId}` }),
        },
      },
    });
    // resolveToWrite only on Alpha / OnlyA — Beta stays Island.
    for (const typeName of ['OnlyA', 'Alpha'] as const) {
      const type = schema.getType(typeName) as any;
      if (!type?.getFields?.()?.author) continue;
      const field = type.getFields().author;
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'authors',
              sourceTypeName: 'Query',
              sourceFieldName: 'author',
              sourceArgs: { id: '{root.authorId}' },
            },
          ],
        },
      };
    }
    const document = parse(/* GraphQL */ `
      {
        items {
          ... on Alpha {
            id
            author {
              id
            }
          }
          ... on Beta {
            id
            author {
              name
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findAuthorNodes = (n: any, acc: any[] = []): any[] => {
      if (!n) return acc;
      if (
        (n.kind === 'Island' || (n.kind === 'Fetch' && n.resolveToWrite)) &&
        (n.fieldNode?.name?.value === 'author' || n.resolveToWrite?.responseKey === 'author')
      ) {
        acc.push(n);
      }
      if (n.continue) findAuthorNodes(n.continue, acc);
      if (n.nodes) for (const c of n.nodes) findAuthorNodes(c, acc);
      if (n.kind === 'Condition') {
        if (n.ifClause) findAuthorNodes(n.ifClause, acc);
        if (n.elseClause) findAuthorNodes(n.elseClause, acc);
      }
      return acc;
    };
    const authorNodes = findAuthorNodes(planTree(plan));
    const parentTypes = new Set(authorNodes.map(h => h.parentTypeName));
    expect(parentTypes.has('Alpha')).toBe(true);
    expect(parentTypes.has('Beta')).toBe(true);
    expect(authorNodes.some(h => h.kind === 'Fetch' && h.resolveToWrite)).toBe(true);
    expect(authorNodes.some(h => h.kind === 'Island')).toBe(true);
    expect(authorNodes.length).toBeGreaterThanOrEqual(2);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      items: [
        { id: 'a', author: { id: '1' } },
        { id: 's', author: { id: '2', name: 'Island-2' } },
        { id: 'b', author: { name: 'Island-3' } },
      ],
    });
  });

  it('does not merge resolveToWrite nodes with different delegated root fields', async () => {
    // Book.author→bookAuthor and Node.author→nodeAuthor must stay separate.
    // Widening a merged node to Node would give Magazine the bookAuthor result.
    // Book must keep bookAuthor only (not also receive nodeAuthor).
    const bookAuthorIds: string[] = [];
    const nodeAuthorIds: string[] = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          bookAuthor(id: ID!): Author
          nodeAuthor(id: ID!): Author
        }
      `,
      resolvers: {
        Query: {
          bookAuthor: (_: unknown, { id }: { id: string }) => {
            bookAuthorIds.push(id);
            return { id, name: `bookAuthor-${id}` };
          },
          nodeAuthor: (_: unknown, { id }: { id: string }) => {
            nodeAuthorIds.push(id);
            return { id, name: `nodeAuthor-${id}` };
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [{ name: 'authors', schema: authors, executor: createDefaultExecutor(authors) }],
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Book implements Node {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Magazine implements Node {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          items: [Node]
        }
      `,
      resolvers: {
        Query: {
          items: () => [
            { __typename: 'Book', id: 'b', authorId: '1' },
            { __typename: 'Magazine', id: 'm', authorId: '2' },
          ],
        },
        Node: { __resolveType: (o: { __typename: string }) => o.__typename },
        Book: { author: () => null },
        Magazine: { author: () => null },
      },
    });
    for (const [typeName, sourceFieldName] of [
      ['Book', 'bookAuthor'],
      ['Node', 'nodeAuthor'],
      ['Magazine', 'nodeAuthor'],
    ] as const) {
      const type = schema.getType(typeName) as any;
      const field = type.getFields().author;
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'authors',
              sourceTypeName: 'Query',
              sourceFieldName,
              sourceArgs: { id: '{root.authorId}' },
            },
          ],
        },
      };
    }
    const document = parse(/* GraphQL */ `
      {
        items {
          ... on Book {
            id
            author {
              name
            }
          }
          ... on Node {
            id
            author {
              name
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findAuthorFetches = (n: any, acc: any[] = []): any[] => {
      if (!n) return acc;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'author') acc.push(n);
      if (n.continue) findAuthorFetches(n.continue, acc);
      if (n.nodes) for (const c of n.nodes) findAuthorFetches(c, acc);
      if (n.kind === 'Condition') {
        if (n.ifClause) findAuthorFetches(n.ifClause, acc);
        if (n.elseClause) findAuthorFetches(n.elseClause, acc);
      }
      return acc;
    };
    const fetches = findAuthorFetches(planTree(plan));
    const rootFields = new Set(
      fetches.map((h: any) => h.rootField?.alias?.value ?? h.rootField?.name?.value),
    );
    expect(rootFields.has('bookAuthor')).toBe(true);
    expect(rootFields.has('nodeAuthor')).toBe(true);
    expect(fetches.length).toBeGreaterThanOrEqual(2);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      items: [
        { id: 'b', author: { name: 'bookAuthor-1' } },
        { id: 'm', author: { name: 'nodeAuthor-2' } },
      ],
    });
    // Payload alone is not enough — bookAuthor must not also run for Magazine
    // (or nodeAuthor for Book) even if a later write would overwrite the name.
    expect(bookAuthorIds).toEqual(['1']);
    expect(nodeAuthorIds).toEqual(['2']);
  });

  it('does not suppress Node author when Book node is skipped by @include', async () => {
    // Concrete Book node is in the plan but runIf is false — interface Fetch
    // must still write Book via nodeAuthor.
    const bookAuthorIds: string[] = [];
    const nodeAuthorIds: string[] = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          bookAuthor(id: ID!): Author
          nodeAuthor(id: ID!): Author
        }
      `,
      resolvers: {
        Query: {
          bookAuthor: (_: unknown, { id }: { id: string }) => {
            bookAuthorIds.push(id);
            return { id, name: `bookAuthor-${id}` };
          },
          nodeAuthor: (_: unknown, { id }: { id: string }) => {
            nodeAuthorIds.push(id);
            return { id, name: `nodeAuthor-${id}` };
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [{ name: 'authors', schema: authors, executor: createDefaultExecutor(authors) }],
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Book implements Node {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          items: [Node]
        }
      `,
      resolvers: {
        Query: {
          items: () => [{ __typename: 'Book', id: 'b', authorId: '1' }],
        },
        Node: { __resolveType: (o: { __typename: string }) => o.__typename },
        Book: { author: () => null },
      },
    });
    for (const [typeName, sourceFieldName] of [
      ['Book', 'bookAuthor'],
      ['Node', 'nodeAuthor'],
    ] as const) {
      const type = schema.getType(typeName) as any;
      const field = type.getFields().author;
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'authors',
              sourceTypeName: 'Query',
              sourceFieldName,
              sourceArgs: { id: '{root.authorId}' },
            },
          ],
        },
      };
    }
    const document = parse(/* GraphQL */ `
      query ($withBook: Boolean!) {
        items {
          ... on Book @include(if: $withBook) {
            id
            author {
              name
            }
          }
          ... on Node {
            id
            author {
              name
            }
          }
        }
      }
    `);
    const result = await exec(getBackboneExecutorBySchema(schema), {
      document,
      variables: { withBook: false },
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      items: [{ id: 'b', author: { name: 'nodeAuthor-1' } }],
    });
    expect(bookAuthorIds).toEqual([]);
    expect(nodeAuthorIds).toEqual(['1']);
  });

  it('does not suppress Node author when Book node targets a different flatten path', async () => {
    // Book.author under featuredBook must not suppress Node.author under items.
    const bookAuthorIds: string[] = [];
    const nodeAuthorIds: string[] = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          bookAuthor(id: ID!): Author
          nodeAuthor(id: ID!): Author
        }
      `,
      resolvers: {
        Query: {
          bookAuthor: (_: unknown, { id }: { id: string }) => {
            bookAuthorIds.push(id);
            return { id, name: `bookAuthor-${id}` };
          },
          nodeAuthor: (_: unknown, { id }: { id: string }) => {
            nodeAuthorIds.push(id);
            return { id, name: `nodeAuthor-${id}` };
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [{ name: 'authors', schema: authors, executor: createDefaultExecutor(authors) }],
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Book implements Node {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          items: [Node]
          featuredBook: Book
        }
      `,
      resolvers: {
        Query: {
          items: () => [{ __typename: 'Book', id: 'b', authorId: '1' }],
          featuredBook: () => ({ __typename: 'Book', id: 'f', authorId: '9' }),
        },
        Node: { __resolveType: (o: { __typename: string }) => o.__typename },
        Book: { author: () => null },
      },
    });
    for (const [typeName, sourceFieldName] of [
      ['Book', 'bookAuthor'],
      ['Node', 'nodeAuthor'],
    ] as const) {
      const type = schema.getType(typeName) as any;
      const field = type.getFields().author;
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'authors',
              sourceTypeName: 'Query',
              sourceFieldName,
              sourceArgs: { id: '{root.authorId}' },
            },
          ],
        },
      };
    }
    const document = parse(/* GraphQL */ `
      {
        featuredBook {
          id
          author {
            name
          }
        }
        items {
          ... on Node {
            id
            author {
              name
            }
          }
        }
      }
    `);
    const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      featuredBook: { id: 'f', author: { name: 'bookAuthor-9' } },
      items: [{ id: 'b', author: { name: 'nodeAuthor-1' } }],
    });
    expect(bookAuthorIds).toEqual(['9']);
    expect(nodeAuthorIds).toEqual(['1']);
  });

  it('unions Node+Book author selections onto bookAuthor when sources differ', async () => {
    // Node requests author { id }; Book requests author { name }. Execute
    // suppresses nodeAuthor for Book — bookAuthor must still return both.
    const bookAuthorIds: string[] = [];
    const nodeAuthorIds: string[] = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          bookAuthor(id: ID!): Author
          nodeAuthor(id: ID!): Author
        }
      `,
      resolvers: {
        Query: {
          bookAuthor: (_: unknown, { id }: { id: string }) => {
            bookAuthorIds.push(id);
            return { id, name: `bookAuthor-${id}` };
          },
          nodeAuthor: (_: unknown, { id }: { id: string }) => {
            nodeAuthorIds.push(id);
            return { id, name: `nodeAuthor-${id}` };
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [{ name: 'authors', schema: authors, executor: createDefaultExecutor(authors) }],
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Book implements Node {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Magazine implements Node {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          items: [Node]
        }
      `,
      resolvers: {
        Query: {
          items: () => [
            { __typename: 'Book', id: 'b', authorId: '1' },
            { __typename: 'Magazine', id: 'm', authorId: '2' },
          ],
        },
        Node: { __resolveType: (o: { __typename: string }) => o.__typename },
        Book: { author: () => null },
        Magazine: { author: () => null },
      },
    });
    for (const [typeName, sourceFieldName] of [
      ['Book', 'bookAuthor'],
      ['Node', 'nodeAuthor'],
    ] as const) {
      const type = schema.getType(typeName) as any;
      const field = type.getFields().author;
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'authors',
              sourceTypeName: 'Query',
              sourceFieldName,
              sourceArgs: { id: '{root.authorId}' },
            },
          ],
        },
      };
    }
    const document = parse(/* GraphQL */ `
      {
        items {
          ... on Node {
            id
            author {
              id
            }
          }
          ... on Book {
            author {
              name
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findAuthorFetches = (n: any, acc: any[] = []): any[] => {
      if (!n) return acc;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'author') acc.push(n);
      if (n.continue) findAuthorFetches(n.continue, acc);
      if (n.nodes) for (const c of n.nodes) findAuthorFetches(c, acc);
      if (n.kind === 'Condition') {
        if (n.ifClause) findAuthorFetches(n.ifClause, acc);
        if (n.elseClause) findAuthorFetches(n.elseClause, acc);
      }
      return acc;
    };
    const bookNode = findAuthorFetches(planTree(plan)).find(
      (h: any) => h.parentTypeName === 'Book',
    );
    const printed = print(bookNode.rootField.selectionSet);
    expect(printed).toContain('id');
    expect(printed).toContain('name');

    const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      items: [
        { id: 'b', author: { id: '1', name: 'bookAuthor-1' } },
        { id: 'm', author: { id: '2' } },
      ],
    });
    expect(bookAuthorIds).toEqual(['1']);
    expect(nodeAuthorIds).toEqual(['2']);
  });

  it('does not treat Condition ifClause concrete node as active when else arm is taken', async () => {
    // Legacy Condition in planRoot: Book resolveToWrite only in ifClause.
    // When the variable is false the scheduler takes elseClause — Node must
    // still write Book via nodeAuthor (lookup must not see the untaken arm).
    const bookAuthorIds: string[] = [];
    const nodeAuthorIds: string[] = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          bookAuthor(id: ID!): Author
          nodeAuthor(id: ID!): Author
        }
      `,
      resolvers: {
        Query: {
          bookAuthor: (_: unknown, { id }: { id: string }) => {
            bookAuthorIds.push(id);
            return { id, name: `bookAuthor-${id}` };
          },
          nodeAuthor: (_: unknown, { id }: { id: string }) => {
            nodeAuthorIds.push(id);
            return { id, name: `nodeAuthor-${id}` };
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [{ name: 'authors', schema: authors, executor: createDefaultExecutor(authors) }],
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Book implements Node {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          items: [Node]
        }
      `,
      resolvers: {
        Query: {
          items: () => [{ __typename: 'Book', id: 'b', authorId: '1' }],
        },
        Node: { __resolveType: (o: { __typename: string }) => o.__typename },
        Book: { author: () => null },
      },
    });
    for (const [typeName, sourceFieldName] of [
      ['Book', 'bookAuthor'],
      ['Node', 'nodeAuthor'],
    ] as const) {
      const type = schema.getType(typeName) as any;
      const field = type.getFields().author;
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'authors',
              sourceTypeName: 'Query',
              sourceFieldName,
              sourceArgs: { id: '{root.authorId}' },
            },
          ],
        },
      };
    }
    const document = parse(/* GraphQL */ `
      query ($useBookSource: Boolean) {
        items {
          ... on Node {
            id
            author {
              name
            }
          }
          ... on Book {
            author {
              name
            }
          }
        }
      }
    `);
    const basePlan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const wrapBookAuthorInCondition = (n: PlanDraftNode): PlanDraftNode => {
      if (
        n.kind === 'Fetch' &&
        n.resolveToWrite?.responseKey === 'author' &&
        n.parentTypeName === 'Book'
      ) {
        return {
          kind: 'Condition',
          condition: 'useBookSource',
          ifClause: n,
        };
      }
      if (n.kind === 'Parallel' || n.kind === 'Sequence') {
        return { ...n, nodes: n.nodes.map(wrapBookAuthorInCondition) };
      }
      if ((n.kind === 'Fetch' || n.kind === 'Island') && n.continue) {
        return { ...n, continue: wrapBookAuthorInCondition(n.continue) };
      }
      return n;
    };
    const root = wrapBookAuthorInCondition(planTree(basePlan));
    const plan = {
      ...basePlan,
      plan: compileQueryPlanExecution(root),
    };
    const result = (await executeQueryPlan(schema, plan, {
      document,
      variables: { useBookSource: false },
      context: {},
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect((result.data as any)?.items?.[0]?.author?.name).toBe('nodeAuthor-1');
    expect(bookAuthorIds).toEqual([]);
    expect(nodeAuthorIds).toEqual(['1']);

    // When ifClause is selected, Book still uses bookAuthor (Node suppressed).
    bookAuthorIds.length = 0;
    nodeAuthorIds.length = 0;
    const planIf = {
      ...basePlan,
      plan: compileQueryPlanExecution(root),
    };
    const resultIf = (await executeQueryPlan(schema, planIf, {
      document,
      variables: { useBookSource: true },
      context: {},
    })) as ExecutionResult;
    expect(resultIf.errors).toBeUndefined();
    expect((resultIf.data as any)?.items?.[0]?.author?.name).toBe('bookAuthor-1');
    expect(bookAuthorIds).toEqual(['1']);
    expect(nodeAuthorIds).toEqual([]);
  });

  it('strips resultPath after gateway prefix when alias shares the projection name', async () => {
    // Alias `profile: book` + projected result:`profile` — first-match strip
    // would remove the gateway alias and leave an extra `profile` in the path.
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          profile: Profile
          name: String!
        }
        type Author {
          id: ID!
          profile: Profile
        }
        type Wrapper {
          profile: Author
        }
        type Query {
          wrapped(id: ID!): Wrapper
        }
      `,
      resolvers: {
        Query: {
          wrapped: () => ({
            profile: { id: '1', profile: { name: null } },
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [{ name: 'authors', schema: authors, executor: createDefaultExecutor(authors) }],
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          projected: Author
        }
        type Author {
          id: ID!
          profile: Profile
        }
        type Profile {
          profile: Profile
          name: String!
        }
        type Query {
          book: Book
        }
      `,
      resolvers: {
        Query: { book: () => ({ id: 'b1', authorId: '1', projected: null }) },
        Book: { projected: () => null },
      },
    });
    const field = (schema.getType('Book') as any).getFields().projected;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'wrapped',
            sourceArgs: { id: '{root.authorId}' },
            result: 'profile',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        profile: book {
          projected {
            profile {
              name
            }
          }
        }
      }
    `);
    const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
    const paths = (result.errors ?? []).map(e => (e as GraphQLError).path?.join('.'));
    expect(paths).toContain('profile.projected.profile.name');
    expect(paths.some(p => p === 'profile.projected.profile.profile.name')).toBe(false);
  });

  it('replaces seeded parent property on first Island write (no mergeRootValues)', async () => {
    // Query.item seeds tags: ["seed"]; Island returns []. Old write replaced;
    // merging as a prior resolver result would keep the longer seeded list.
    const schema = stitchSchemas({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
          tags: [String]
        }
        type Query {
          item: Item
        }
      `,
      resolvers: {
        Query: {
          item: () => ({ id: '1', tags: ['seed'] }),
        },
        Item: {
          tags: () => [],
        },
      },
    });
    const document = parse(/* GraphQL */ `
      {
        item {
          id
          tags
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ item: { id: '1', tags: [] } });
  });

  it('preserves null-bubbled resolveToWrite error path suffixes (repeated keys + resultPath)', async () => {
    // Forced relocate must keep deeper suffixes for:
    // - repeated response keys (`profile.profile.name`)
    // - errors bubbled onto the resolved field itself (`pushFieldError`)
    // - projected `resultPath` (source-relative path → gateway suffix)
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          profile: Profile
          name: String!
        }
        type Author {
          id: ID!
          profile: Profile
        }
        type Wrapper {
          items: [Author]
        }
        type Query {
          author(id: ID!): Author
          wrapped(id: ID!): Wrapper
        }
      `,
      resolvers: {
        Query: {
          author: () => ({
            id: '1',
            profile: { profile: { name: null } },
          }),
          wrapped: () => ({
            items: [{ id: '1', profile: { name: null } }],
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [{ name: 'authors', schema: authors, executor: createDefaultExecutor(authors) }],
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          author: Author
          projected: Author
        }
        type Profile {
          profile: Profile
          name: String!
        }
        type Author {
          id: ID!
          profile: Profile
        }
        type Query {
          book: Book
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: 'b1', authorId: '1', author: null, projected: null }),
        },
        Book: {
          author: () => null,
          projected: () => null,
        },
      },
    });
    for (const fieldName of ['author', 'projected'] as const) {
      const field = (schema.getType('Book') as any).getFields()[fieldName];
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'authors',
              sourceTypeName: 'Query',
              sourceFieldName: fieldName === 'author' ? 'author' : 'wrapped',
              sourceArgs: { id: '{root.authorId}' },
              ...(fieldName === 'projected' ? { result: 'items[0]' } : {}),
            },
          ],
        },
      };
    }
    const document = parse(/* GraphQL */ `
      {
        book {
          author {
            profile {
              profile {
                name
              }
            }
          }
          projected {
            profile {
              name
            }
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.data?.book).toEqual({
      author: { profile: { profile: null } },
      projected: { profile: null },
    });
    const paths = (result.errors ?? []).map(e => (e as GraphQLError).path?.join('.'));
    expect(paths.some(p => p === 'book.author.profile.profile.name')).toBe(true);
    expect(paths.some(p => p === 'book.projected.profile.name')).toBe(true);
  });

  it('pushFieldError keeps deeper suffix when resolveToWrite value is the Error leaf', async () => {
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          profile: Profile
        }
        type Profile {
          name: String!
        }
        type Query {
          author(id: ID!): Author
        }
      `,
      resolvers: {
        Query: {
          author: () => null,
        },
      },
    });
    // Force the node to see an Error value (bubbled onto the field itself) with a
    // deeper original path — exercise pushFieldError suffix preservation.
    const baseExec = createDefaultExecutor(authors);
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'authors',
          schema: authors,
          executor: (async () => {
            const err = new GraphQLError('author failed', {
              path: ['author', 'profile', 'name'],
            });
            return { data: { author: err as any }, errors: [err] };
          }) as typeof baseExec,
        },
      ],
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          author: Author
        }
        type Author {
          id: ID!
          profile: Profile
        }
        type Profile {
          name: String!
        }
        type Query {
          book: Book
        }
      `,
      resolvers: {
        Query: { book: () => ({ id: 'b1', authorId: '1', author: null }) },
        Book: { author: () => null },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'author',
            sourceArgs: { id: '{root.authorId}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        book {
          author {
            profile {
              name
            }
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    const paths = (result.errors ?? []).map(e => (e as GraphQLError).path?.join('.'));
    expect(paths).toContain('book.author.profile.name');
  });

  it('pushFieldError strips resultPath items.0 when Error bubbles onto projected list item', async () => {
    // Error value sits at items[0] with path still carrying the projection
    // (`items.0.profile.name`). Gateway path must be book.projected.profile.name
    // — not book.projected.items.0.profile.name. Error at the projected field
    // itself (path === resultPath) reports book.projected with no leftover segs.
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          profile: Profile
        }
        type Profile {
          name: String!
        }
        type Wrapper {
          items: [Author]
        }
        type Query {
          wrapped(id: ID!): Wrapper
        }
      `,
      resolvers: {
        Query: {
          wrapped: () => null,
        },
      },
    });
    const baseExec = createDefaultExecutor(authors);
    const makeSchema = (errorPath: Array<string | number>) => {
      const schema = stitchSchemas({
        subschemas: [
          {
            name: 'authors',
            schema: authors,
            executor: (async () => {
              const err = new GraphQLError('projected failed', { path: errorPath });
              return {
                data: { wrapped: { items: [err as any] } },
                errors: [err],
              };
            }) as typeof baseExec,
          },
        ],
        typeDefs: /* GraphQL */ `
          type Book {
            id: ID!
            authorId: ID!
            projected: Author
          }
          type Author {
            id: ID!
            profile: Profile
          }
          type Profile {
            name: String!
          }
          type Query {
            book: Book
          }
        `,
        resolvers: {
          Query: { book: () => ({ id: 'b1', authorId: '1', projected: null }) },
          Book: { projected: () => null },
        },
      });
      const field = (schema.getType('Book') as any).getFields().projected;
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'authors',
              sourceTypeName: 'Query',
              sourceFieldName: 'wrapped',
              sourceArgs: { id: '{root.authorId}' },
              result: 'items[0]',
            },
          ],
        },
      };
      return schema;
    };
    const document = parse(/* GraphQL */ `
      {
        book {
          projected {
            profile {
              name
            }
          }
        }
      }
    `);

    const deep = await exec(
      getBackboneExecutorBySchema(makeSchema(['items', 0, 'profile', 'name'])),
      {
        document,
        context: {},
      },
    );
    const deepPaths = (deep.errors ?? []).map(e => (e as GraphQLError).path?.join('.'));
    expect(deepPaths).toContain('book.projected.profile.name');
    expect(deepPaths.some(p => p?.includes('items'))).toBe(false);

    const atField = await exec(getBackboneExecutorBySchema(makeSchema(['items', 0])), {
      document,
      context: {},
    });
    const fieldPaths = (atField.errors ?? []).map(e => (e as GraphQLError).path?.join('.'));
    expect(fieldPaths).toContain('book.projected');
    expect(fieldPaths.some(p => p?.includes('items'))).toBe(false);
  });

  it('preserves sourceSelectionSet args when merging overlapping resolveToWrite fragments', async () => {
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
          extra: String
        }
        type Wrapper {
          items(limit: Int!): [Item]
        }
        type Query {
          complexData(id: String!): Wrapper
        }
      `,
      resolvers: {
        Query: {
          complexData: (_: unknown, { id }: { id: string }) => ({
            items: ({ limit }: { limit: number }) =>
              Array.from({ length: limit }, (_, i) => ({
                key: `k:${id}:${i}`,
                extra: `e:${id}:${i}`,
              })),
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        type Target {
          id: String
          complexDataItem: Item
        }
        type Item {
          key: String
          extra: String
        }
        extend type Query {
          targets: [Target]
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 't1' }],
        },
        Target: {
          complexDataItem: () => null,
        },
      },
    });
    const field = (schema.getType('Target') as any).getFields().complexDataItem;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Subgraph1',
            sourceTypeName: 'Query',
            sourceFieldName: 'complexData',
            sourceArgs: { id: '{root.id}' },
            result: 'items[0]',
            // Override must survive LocalField merge (limit is required remotely).
            sourceSelectionSet: '{ items(limit: 1) { key extra } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        targets {
          ... on Target {
            complexDataItem {
              key
            }
          }
          ... on Target {
            complexDataItem {
              extra
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findComplex = (n: any, acc: any[] = []): any[] => {
      if (!n) return acc;
      if (n.kind === 'Fetch' && n.resolveToWrite?.responseKey === 'complexDataItem') acc.push(n);
      if (n.continue) findComplex(n.continue, acc);
      if (n.nodes) for (const c of n.nodes) findComplex(c, acc);
      return acc;
    };
    const nodes = findComplex(planTree(plan));
    expect(nodes).toHaveLength(1);
    expect(nodes[0].resolveToWrite.sourceSelectionSet).toBe('{ items(limit: 1) { key extra } }');
    const printed = print(nodes[0].rootField.selectionSet);
    expect(printed).toMatch(/items\s*\(\s*limit:\s*1\s*\)/);
    expect(printed).toContain('key');
    expect(printed).toContain('extra');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ complexDataItem: { key: 'k:t1:0', extra: 'e:t1:0' } }],
    });
  });

  it('harvestEmbeddedErrors strips resultPath before walk-leaf suffix fallback', async () => {
    // Embedded error under members[0] arrives with source path still carrying
    // items.0. Walk is at book.projected.members.0 — walk-leaf fallback must
    // not latch onto the consumed items index (would repeat members.0).
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Member {
          name: String!
        }
        type Author {
          id: ID!
          members: [Member]
        }
        type Wrapper {
          items: [Author]
        }
        type Query {
          wrapped(id: ID!): Wrapper
        }
      `,
      resolvers: {
        Query: {
          wrapped: () => null,
        },
      },
    });
    const err = new GraphQLError('member failed', {
      path: ['items', 0, 'members', 0, 'name'],
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'authors',
          schema: authors,
          executor: (async () => ({
            data: {
              wrapped: {
                items: [
                  {
                    id: '1',
                    members: [err as any],
                  },
                ],
              },
            },
            errors: [err],
          })) as ReturnType<typeof createDefaultExecutor>,
        },
      ],
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          projected: Author
        }
        type Author {
          id: ID!
          members: [Member]
        }
        type Member {
          name: String!
        }
        type Query {
          book: Book
        }
      `,
      resolvers: {
        Query: { book: () => ({ id: 'b1', authorId: '1', projected: null }) },
        Book: { projected: () => null },
      },
    });
    const field = (schema.getType('Book') as any).getFields().projected;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'wrapped',
            sourceArgs: { id: '{root.authorId}' },
            result: 'items[0]',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        book {
          projected {
            members {
              name
            }
          }
        }
      }
    `);
    const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
    const paths = (result.errors ?? []).map(e => (e as GraphQLError).path?.join('.'));
    expect(paths).toContain('book.projected.members.0.name');
    expect(paths.some(p => p?.includes('members.0.members'))).toBe(false);
    expect(paths.some(p => p?.includes('items'))).toBe(false);
  });

  it('keeps root mutation resolveToWrite nodes in document order', async () => {
    const calls: string[] = [];
    const source = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
        }
        type Mutation {
          writeA(id: ID!): Item
          writeB(id: ID!): Item
        }
        type Query {
          _empty: String
        }
      `,
      resolvers: {
        Mutation: {
          writeA: (_: unknown, { id }: { id: string }) => {
            calls.push('A');
            return { id: `A:${id}` };
          },
          writeB: (_: unknown, { id }: { id: string }) => {
            calls.push('B');
            return { id: `B:${id}` };
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Subgraph1',
          schema: source,
          executor: createDefaultExecutor(source),
        },
      ],
      typeDefs: /* GraphQL */ `
        extend type Mutation {
          first: Item
          second: Item
        }
      `,
      resolvers: {
        Mutation: {
          first: () => null,
          second: () => null,
        },
      },
    });
    const mutationType = schema.getMutationType() as any;
    for (const [fieldName, sourceFieldName] of [
      ['first', 'writeA'],
      ['second', 'writeB'],
    ] as const) {
      const field = mutationType.getFields()[fieldName];
      field.extensions = {
        ...field.extensions,
        directives: {
          resolveTo: [
            {
              sourceName: 'Subgraph1',
              sourceTypeName: 'Mutation',
              sourceFieldName,
              sourceArgs: { id: '{root.id}' },
            },
          ],
        },
      };
    }
    const document = parse(/* GraphQL */ `
      mutation {
        first {
          id
        }
        second {
          id
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const nodes: any[] = [];
    const walk = (n: any) => {
      if (!n) return;
      if (n.kind === 'Fetch' && n.resolveToWrite) nodes.push(n);
      if (n.continue) walk(n.continue);
      if (n.nodes) for (const c of n.nodes) walk(c);
    };
    walk(planTree(plan));
    const first = nodes.find(h => h.resolveToWrite.responseKey === 'first');
    const second = nodes.find(h => h.resolveToWrite.responseKey === 'second');
    expect(first?.id).toBeTruthy();
    expect(second?.id).toBeTruthy();
    // Mutation serialization: second waits on first; first must not wait on second
    // (argument-enrichment must not add a reverse edge for rootValue args).
    expect(second.dependsOn ?? []).toContain(first.id);
    expect(first.dependsOn ?? []).not.toContain(second.id);

    const executor = getBackboneExecutorBySchema(schema);
    calls.length = 0;
    const result = await exec(executor, {
      document,
      context: {},
      rootValue: { id: 'rv' },
    });
    expect(result.errors).toBeUndefined();
    expect(calls).toEqual(['A', 'B']);
    expect(result.data).toEqual({
      first: { id: 'A:rv' },
      second: { id: 'B:rv' },
    });
  });

  it('plans batch @resolveTo (keysArg) as BatchFetch + resolveToBatch', async () => {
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
          authors: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => (id === '1' ? { id: '1', name: 'Jane Doe' } : null)),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          title: String!
          authorId: ID!
        }
        type Query {
          books: [Book]
          book(id: ID!): Book
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: '0', title: 'Lorem Ipsum', authorId: '1' },
            { id: '1', title: 'Dolor Sit', authorId: '1' },
          ],
          book: () => ({ id: '0', title: 'Lorem Ipsum', authorId: '1' }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const bookType = schema.getType('Book') as any;
    const field = bookType.getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
          },
        ],
      },
    };

    const document = parse(/* GraphQL */ `
      {
        books {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const findAuthorBatch = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') return n;
      if (n.continue) {
        const c = findAuthorBatch(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findAuthorBatch(c);
          if (f) return f;
        }
      }
      return null;
    };
    const authorNode = findAuthorBatch(planTree(plan));
    expect(authorNode).toBeTruthy();
    expect(authorNode.kind).toBe('BatchFetch');
    expect(authorNode.resolveToBatch).toMatchObject({
      responseKey: 'author',
      keyField: 'authorId',
      keysArg: 'ids',
      valueKeyField: 'id',
    });
    expect(authorNode.resolveToWrite).toBeUndefined();

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [
        { id: '0', author: { id: '1', name: 'Jane Doe' } },
        { id: '1', author: { id: '1', name: 'Jane Doe' } },
      ],
    });
  });

  it('merges overlapping fragment selections on the same resolveToBatch field', async () => {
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
          authors: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => (id === '1' ? { id: '1', name: 'Jane Doe' } : null)),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          title: String!
          authorId: ID!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', title: 'Lorem', authorId: '1' }],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          ... on Book {
            author {
              id
            }
          }
          ... on Book {
            author {
              name
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const batches: any[] = [];
    const walk = (n: any) => {
      if (!n) return;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') batches.push(n);
      if (n.continue) walk(n.continue);
      if (n.nodes) for (const c of n.nodes) walk(c);
    };
    walk(planTree(plan));
    expect(batches).toHaveLength(1);
    const printed = print({
      kind: Kind.SELECTION_SET,
      selections: batches[0].resolveToBatch.clientFieldNode.selectionSet.selections,
    });
    expect(printed).toContain('id');
    expect(printed).toContain('name');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [{ author: { id: '1', name: 'Jane Doe' } }],
    });
  });

  it('merges overlapping BatchFetch fragments with resultType when client omits valueKeyField', async () => {
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        union Person = Author
        type Author {
          id: ID!
          name: String!
          bio: String
        }
        type Query {
          people(ids: [ID!]!): [Person]
        }
      `,
      resolvers: {
        Query: {
          people: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id =>
              id === '1' ? { __typename: 'Author', id: '1', name: 'Jane', bio: 'bio' } : null,
            ),
        },
        Person: {
          __resolveType: () => 'Author',
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', authorId: '1' }],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
          bio: String
        }
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'people',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            resultType: 'Author',
          },
        ],
      },
    };
    // Client omits `id` (the join key) across both overlapping fragments.
    const document = parse(/* GraphQL */ `
      {
        books {
          ... on Book {
            author {
              name
            }
          }
          ... on Book {
            author {
              bio
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const batches: any[] = [];
    const walk = (n: any) => {
      if (!n) return;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') batches.push(n);
      if (n.continue) walk(n.continue);
      if (n.nodes) for (const c of n.nodes) walk(c);
    };
    walk(planTree(plan));
    expect(batches).toHaveLength(1);
    expect(batches[0].resolveToBatch.resultType).toBe('Author');
    expect(batches[0].resolveToBatch.valueKeyField).toBe('id');
    const printed = print(batches[0].resolveToBatch.rootField.selectionSet).replace(/\s+/g, ' ');
    // Key injected inside resultType fragment after merge; client never asked for it.
    expect(printed).toMatch(
      /\.\.\.\s*on\s+Author\s*\{\s*(?:(?:name|bio|id)\s+){2}(?:name|bio|id)\s*\}/,
    );
    expect(printed).toContain('id');
    expect(printed).toContain('name');
    expect(printed).toContain('bio');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [{ author: { name: 'Jane', bio: 'bio' } }],
    });
  });

  it('injects valueKeyField under result path and ignores aliased key names', async () => {
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type AuthorPage {
          items: [Author]
        }
        type Query {
          authorsPage(ids: [ID]): AuthorPage
        }
      `,
      resolvers: {
        Query: {
          authorsPage: (_: unknown, { ids }: { ids: string[] }) => ({
            items: ids.map(id => (id === '1' ? { id: '1', name: 'Jane' } : null)),
          }),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', authorId: '1' }],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authorsPage',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            result: 'items',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            authorId: id
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBatch = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') return n;
      if (n.continue) {
        const c = findBatch(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBatch(c);
          if (f) return f;
        }
      }
      return null;
    };
    const batch = findBatch(planTree(plan));
    expect(batch).toBeTruthy();
    const printed = print(batch.resolveToBatch.rootField.selectionSet!);
    // Key lives under items; aliased authorId:id does not satisfy the inject.
    expect(printed.replace(/\s+/g, ' ')).toMatch(/items\s*\{\s*authorId\s*:\s*id\s+name\s+id\s*\}/);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [{ author: { authorId: '1', name: 'Jane' } }],
    });
  });

  it('interpolates resolveToBatch additionalArgs from client field args', async () => {
    const seen: Array<{ ids: string[]; language?: string }> = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID], language: String): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[]; language?: string }) => {
            seen.push(args);
            return args.ids.map(id =>
              id === '1' ? { id: '1', name: `Jane:${args.language ?? ''}` } : null,
            );
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', authorId: '1' }],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author(language: String): Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            additionalArgs: { language: '{args.language}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          author(language: "tr") {
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(seen).toEqual([{ ids: ['1'], language: 'tr' }]);
    expect(result.data).toEqual({
      books: [{ author: { id: '1', name: 'Jane:tr' } }],
    });
  });

  it('maps index-aligned resolveToBatch results and dedupes packed keys', async () => {
    const seen: string[][] = [];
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
          authors: (_: unknown, { ids }: { ids: string[] }) => {
            seen.push(ids);
            return ids.map(id => ({ id, name: `A${id}` }));
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: '0', authorId: '1' },
            { id: '1', authorId: '1' },
            { id: '2', authorId: null },
            { id: '3', authorId: '2' },
          ],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(seen).toEqual([['1', '2']]);
    expect(result.data).toEqual({
      books: [
        { id: '0', author: { id: '1', name: 'A1' } },
        { id: '1', author: { id: '1', name: 'A1' } },
        { id: '2', author: null },
        { id: '3', author: { id: '2', name: 'A2' } },
      ],
    });
  });

  it('errors when index-aligned resolveToBatch returns the wrong item count', async () => {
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
          // Drop the second key so positional mapping would otherwise shift.
          authors: (_: unknown, { ids }: { ids: string[] }) =>
            ids.slice(0, 1).map(id => ({ id, name: `A${id}` })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: '0', authorId: '1' },
            { id: '1', authorId: '2' },
          ],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toHaveLength(2);
    expect(result.errors![0]!.message).toContain('returned 1 items for 2 keys');
    expect(result.errors![0]!.path).toEqual(['books', 0, 'author']);
    expect(result.errors![1]!.path).toEqual(['books', 1, 'author']);
    expect(result.data).toEqual({
      books: [
        { id: '0', author: null },
        { id: '1', author: null },
      ],
    });
  });

  it('batches root-level @resolveTo keys from rootValue and injects dotted keyField deps', async () => {
    const seen: string[][] = [];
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
          authors: (_: unknown, { ids }: { ids: string[] }) => {
            seen.push(ids);
            return ids.map(id => ({ id, name: `A${id}` }));
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Account {
          id: ID!
        }
        type Book {
          id: ID!
          account: Account!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', account: { id: '9' } }],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Query {
          viewerAuthor: Author
        }
        extend type Book {
          accountAuthor: Author
        }
      `,
      resolvers: {
        Query: {
          viewerAuthor: () => null,
        },
        Book: {
          accountAuthor: () => null,
        },
      },
    });
    const viewerField = (schema.getType('Query') as any).getFields().viewerAuthor;
    viewerField.extensions = {
      ...viewerField.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
          },
        ],
      },
    };
    const accountAuthorField = (schema.getType('Book') as any).getFields().accountAuthor;
    accountAuthorField.extensions = {
      ...accountAuthorField.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'account.id',
            keysArg: 'ids',
            valueKeyField: 'id',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        viewerAuthor {
          id
          name
        }
        books {
          accountAuthor {
            id
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBatch = (n: any, responseKey: string): any => {
      if (!n) return null;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === responseKey) return n;
      if (n.continue) {
        const c = findBatch(n.continue, responseKey);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBatch(c, responseKey);
          if (f) return f;
        }
      }
      return null;
    };
    expect(findBatch(planTree(plan), 'viewerAuthor')).toBeTruthy();
    expect(findBatch(planTree(plan), 'accountAuthor')).toBeTruthy();

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, {
      document,
      context: {},
      rootValue: { authorId: '7' },
    });
    expect(result.errors).toBeUndefined();
    expect(seen).toEqual([['7'], ['9']]);
    expect(result.data).toEqual({
      viewerAuthor: { id: '7', name: 'A7' },
      books: [{ accountAuthor: { id: '9', name: 'A9' } }],
    });
  });

  it('merges @resolveTo requiredSelectionSet aliases/args into parent Fetch deps', async () => {
    const seen: Array<{ ids: string[]; tag?: string }> = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID], tag: String): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[]; tag?: string }) => {
            seen.push(args);
            return args.ids.map(id => ({ id, name: `${args.tag ?? ''}:${id}` }));
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          label(lang: String): String
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', authorId: '1', label: 'ignored' }],
        },
        Book: {
          label: (_: unknown, { lang }: { lang?: string }) => `tag-${lang ?? ''}`,
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            // Alias + argued field the client omits; must land on parent Fetch.
            requiredSelectionSet: '{ joinId: authorId, label(lang: "tr") }',
            additionalArgs: { tag: '{root.label}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBy(c, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const booksFetch = findBy(
      planTree(plan),
      n => n.kind === 'Fetch' && n.rootField?.name?.value === 'books',
    );
    expect(booksFetch).toBeTruthy();
    const printed = print(booksFetch.selectionSet ?? booksFetch.rootField?.selectionSet);
    expect(printed).toContain('joinId');
    expect(printed).toContain('authorId');
    expect(printed).toMatch(/label\s*\(\s*lang:\s*"tr"\s*\)/);

    const authorBatch = findBy(
      planTree(plan),
      n => n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author',
    );
    expect(authorBatch).toBeTruthy();
    expect(authorBatch.resolveToBatch.additionalArgTemplates).toBeUndefined();
    expect(authorBatch.resolveToBatch.additionalArgsJsonSelection).toMatch(/\$this\.label/);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(seen).toEqual([{ ids: ['1'], tag: 'tag-tr' }]);
    expect(result.data).toEqual({
      books: [{ author: { id: '1', name: 'tag-tr:1' } }],
    });
  });

  it('registers requiredSelectionSet deps under nested object parents', async () => {
    const seen: Array<{ ids: string[]; tag?: string }> = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID], tag: String): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[]; tag?: string }) => {
            seen.push(args);
            return args.ids.map(id => ({ id, name: `${args.tag ?? ''}:${id}` }));
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          label(lang: String): String
        }
        type Library {
          books: [Book]
        }
        type Query {
          library: Library
        }
      `,
      resolvers: {
        Query: {
          library: () => ({ books: [{ id: '0', authorId: '1', label: 'ignored' }] }),
        },
        Book: {
          label: (_: unknown, { lang }: { lang?: string }) => `tag-${lang ?? ''}`,
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ label(lang: "tr") }',
            additionalArgs: { tag: '{root.label}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        library {
          books {
            author {
              id
              name
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBy(c, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const libraryFetch = findBy(
      planTree(plan),
      n => n.kind === 'Fetch' && n.rootField?.name?.value === 'library',
    );
    expect(libraryFetch).toBeTruthy();
    const printed = print(libraryFetch.selectionSet ?? libraryFetch.rootField?.selectionSet);
    expect(printed).toMatch(/label\s*\(\s*lang:\s*"tr"\s*\)/);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    // Coalesced BatchFetch: one packed call with requiredSelectionSet-derived tag.
    expect(seen).toEqual([{ ids: ['1'], tag: 'tag-tr' }]);
    expect(result.data).toEqual({
      library: { books: [{ author: { id: '1', name: 'tag-tr:1' } }] },
    });
  });

  it('keeps client label(lang) when requiredSelectionSet needs a different lang', async () => {
    const seen: Array<{ ids: string[]; tag?: string }> = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID], tag: String): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[]; tag?: string }) => {
            seen.push(args);
            return args.ids.map(id => ({ id, name: `${args.tag ?? ''}:${id}` }));
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          label(lang: String): String
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', authorId: '1', label: 'ignored' }],
        },
        Book: {
          label: (_: unknown, { lang }: { lang?: string }) => `tag-${lang ?? ''}`,
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ label(lang: "tr") }',
            additionalArgs: { tag: '{root.label}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          label(lang: "en")
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBy(c, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const booksFetch = findBy(
      planTree(plan),
      n => n.kind === 'Fetch' && n.rootField?.name?.value === 'books',
    );
    const printed = print(booksFetch.selectionSet ?? booksFetch.rootField?.selectionSet);
    expect(printed).toMatch(/label\s*\(\s*lang:\s*"en"\s*\)/);
    expect(printed).toMatch(/__mesh_rss_label\s*:\s*label\s*\(\s*lang:\s*"tr"\s*\)/);
    const authorBatch = findBy(
      planTree(plan),
      n => n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author',
    );
    expect(authorBatch.resolveToBatch.additionalArgTemplates).toBeUndefined();
    expect(authorBatch.resolveToBatch.additionalArgsJsonSelection).toMatch(
      /\$this\.__mesh_rss_label/,
    );

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(seen).toEqual([{ ids: ['1'], tag: 'tag-tr' }]);
    expect(result.data).toEqual({
      books: [{ label: 'tag-en', author: { id: '1', name: 'tag-tr:1' } }],
    });
  });

  it('merges requiredSelectionSet before inferred root paths so argued fields win', async () => {
    const seen: Array<{ ids: string[] }> = [];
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
            seen.push(args);
            return args.ids.map(id => ({ id, name: `A${id}` }));
          },
        },
      },
    });
    const profiles = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
          email: String
        }
        type Book {
          id: ID!
          profile(lang: String): Profile
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0' }],
        },
        Book: {
          profile: (_: unknown, { lang }: { lang?: string }) => ({
            id: lang === 'tr' ? '9' : '1',
            email: `${lang}@x`,
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'profiles', schema: profiles, executor: createDefaultExecutor(profiles) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'profile.id',
            keysArg: 'ids',
            valueKeyField: 'id',
            // Argued profile must win over bare path injection from keyField.
            requiredSelectionSet: '{ profile(lang: "tr") { id } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBy(c, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const booksFetch = findBy(
      planTree(plan),
      n => n.kind === 'Fetch' && n.rootField?.name?.value === 'books',
    );
    const printed = print(booksFetch.selectionSet ?? booksFetch.rootField?.selectionSet);
    expect(printed).toMatch(/profile\s*\(\s*lang:\s*"tr"\s*\)/);
    expect(printed).not.toMatch(/(?:^|[^{\w])profile\s*\{/);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(seen).toEqual([{ ids: ['9'] }]);
    expect(result.data).toEqual({
      books: [{ author: { id: '9', name: 'A9' } }],
    });
  });

  it('stamps @skip/@include from requiredSelectionSet inline fragments onto fields', async () => {
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID], tag: String): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[]; tag?: string }) =>
            args.ids.map(id => ({ id, name: `${args.tag ?? ''}:${id}` })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          label(lang: String): String
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', authorId: '1' }],
        },
        Book: {
          label: () => 'tag-tr',
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ ... @skip(if: true) { label(lang: "tr") } }',
            additionalArgs: { tag: '{root.label}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            id
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBy(c, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const booksFetch = findBy(
      planTree(plan),
      n => n.kind === 'Fetch' && n.rootField?.name?.value === 'books',
    );
    const printed = print(booksFetch.selectionSet ?? booksFetch.rootField?.selectionSet);
    expect(printed).toMatch(/@skip\s*\(\s*if:\s*true\s*\)/);
  });

  it('merges fragment-only requiredSelectionSet nests into parent deps', async () => {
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
          authors: (_: unknown, args: { ids: string[] }) =>
            args.ids.map(id => ({ id, name: `A${id}` })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
          email: String
        }
        type Book {
          id: ID!
          profile: Profile
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', profile: { id: '1', email: 'a@x' } }],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'profile.id',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ profile { ... on Profile { email } } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            id
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBy(c, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const booksFetch = findBy(
      planTree(plan),
      n => n.kind === 'Fetch' && n.rootField?.name?.value === 'books',
    );
    const printed = print(booksFetch.selectionSet ?? booksFetch.rootField?.selectionSet);
    expect(printed).toContain('email');
    expect(printed).toMatch(/\.\.\.\s*on\s*Profile/);
  });

  it('groups resolveToBatch parents by evaluated {root.*} additionalArgs', async () => {
    const seen: Array<{ ids: string[]; locale?: string }> = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID], locale: String): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[]; locale?: string }) => {
            seen.push(args);
            return args.ids.map(id => ({ id, name: `${args.locale ?? ''}:${id}` }));
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          locale: String!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: '0', authorId: '1', locale: 'en' },
            { id: '1', authorId: '1', locale: 'en' },
            // Same key as en, different locale: must not reuse the en result.
            { id: '2', authorId: '1', locale: 'tr' },
            { id: '3', authorId: '2', locale: 'tr' },
            { id: '4', authorId: '3', locale: 'tr' },
          ],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            additionalArgs: { locale: '{root.locale}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findAuthor = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') return n;
      if (n.continue) {
        const c = findAuthor(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findAuthor(c);
          if (f) return f;
        }
      }
      return null;
    };
    expect(findAuthor(planTree(plan))?.kind).toBe('BatchFetch');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    // One packed call per distinct locale; keys dedupe inside a group only.
    expect(seen).toEqual(
      expect.arrayContaining([
        { ids: ['1'], locale: 'en' },
        { ids: ['1', '2', '3'], locale: 'tr' },
      ]),
    );
    expect(seen).toHaveLength(2);
    expect(result.data).toEqual({
      books: [
        { id: '0', author: { id: '1', name: 'en:1' } },
        { id: '1', author: { id: '1', name: 'en:1' } },
        { id: '2', author: { id: '1', name: 'tr:1' } },
        { id: '3', author: { id: '2', name: 'tr:2' } },
        { id: '4', author: { id: '3', name: 'tr:3' } },
      ],
    });
  });

  it('plans dotted-destination additionalArgs as BatchFetch + resolveToBatch', async () => {
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID], filter: AuthorFilter): [Author]
        }
        input AuthorFilter {
          country: String
          language: String
        }
      `,
      resolvers: {
        Query: {
          authors: (
            _: unknown,
            { ids, filter }: { ids?: string[]; filter?: { country?: string; language?: string } },
          ) =>
            (ids ?? []).map(id => ({
              id,
              name: `${filter?.language ?? ''}:${filter?.country ?? ''}:${id}`,
            })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          country: String!
          language: String!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: '0', authorId: '1', country: 'TR', language: 'tr' },
            { id: '1', authorId: '2', country: 'US', language: 'en' },
          ],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            additionalArgs: {
              'filter.country': '{root.country}',
              'filter.language': '{root.language}',
            },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findAuthor = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') {
        return n;
      }
      if (n.continue) {
        const c = findAuthor(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findAuthor(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findAuthor(planTree(plan));
    expect(node?.kind).toBe('BatchFetch');
    expect(node.resolveToBatch.additionalArgTemplates).toBeUndefined();
    expect(node.resolveToBatch.additionalArgsJsonSelection).toMatch(/\$this\.country/);
    expect(node.resolveToBatch.additionalArgsJsonSelection).toMatch(/\$this\.language/);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [{ author: { id: '1', name: 'tr:TR:1' } }, { author: { id: '2', name: 'en:US:2' } }],
    });
  });

  // Shallow `{...sourceArgs,...additionalArgs}` drops nested leaves under a
  // shared top-level key; BatchFetch must flatten-then-merge (additionalArgs wins).
  it('BatchFetch merges nested sourceArgs + additionalArgs leaf paths', async () => {
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        input AuthorFilter {
          country: String
          language: String
        }
        type Query {
          authors(ids: [ID], filter: AuthorFilter): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (
            _: unknown,
            { ids, filter }: { ids: string[]; filter?: { country?: string; language?: string } },
          ) =>
            ids.map(id => ({
              id,
              name: `${filter?.language ?? ''}:${filter?.country ?? ''}:${id}`,
            })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          country: String!
          language: String!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: '0', authorId: '1', country: 'TR', language: 'tr' },
            { id: '1', authorId: '2', country: 'US', language: 'en' },
          ],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            // Nested objects under the same top-level key — must compose leaves.
            sourceArgs: {
              filter: { country: '{root.country}' },
            },
            additionalArgs: {
              filter: { language: '{root.language}' },
            },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findAuthor = (n: any): any => {
      if (!n) return null;
      if (n.kind === 'BatchFetch' && n.resolveToBatch?.responseKey === 'author') {
        return n;
      }
      if (n.continue) {
        const c = findAuthor(n.continue);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findAuthor(c);
          if (f) return f;
        }
      }
      return null;
    };
    const node = findAuthor(planTree(plan));
    expect(node?.kind).toBe('BatchFetch');
    // Merged object sourceArgs + additionalArgs compile to one JSONSelection.
    expect(node.resolveToBatch.additionalArgTemplates).toBeUndefined();
    expect(node.resolveToBatch.sourceArgsJsonSelection).toBeUndefined();
    expect(node.resolveToBatch.additionalArgsJsonSelection).toMatch(/\$this\.country/);
    expect(node.resolveToBatch.additionalArgsJsonSelection).toMatch(/\$this\.language/);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [{ author: { id: '1', name: 'tr:TR:1' } }, { author: { id: '2', name: 'en:US:2' } }],
    });
  });

  it('injects every {root.*} path from multi-placeholder additionalArgs', async () => {
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID], label: String): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, { ids, label }: { ids: string[]; label?: string }) =>
            ids.map(id => ({ id, name: `${label ?? ''}:${id}` })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
          country: String!
          language: String!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', authorId: '1', country: 'TR', language: 'tr' }],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            additionalArgs: { label: '{root.country}-{root.language}' },
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          author {
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [{ author: { id: '1', name: 'TR-tr:1' } }],
    });
  });

  it('writes null and parent-path errors when resolveToBatch delegation fails', async () => {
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
          authors: () => {
            throw new Error('authors down');
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: '0', authorId: '1' },
            { id: '1', authorId: '2' },
          ],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          id
          author {
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toHaveLength(2);
    expect(result.errors![0]!.message).toContain('authors down');
    expect(result.errors![0]!.path).toEqual(['books', 0, 'author']);
    expect(result.errors![1]!.path).toEqual(['books', 1, 'author']);
    expect(result.data).toEqual({
      books: [
        { id: '0', author: null },
        { id: '1', author: null },
      ],
    });
  });

  it('writes null for missing resolveToBatch join keys on list fields', async () => {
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
          authors: (_: unknown, { ids }: { ids: string[] }) =>
            ids.filter(Boolean).map(id => ({ id, name: `A${id}` })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: '0', authorId: null },
            { id: '1', authorId: '2' },
          ],
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          authors: [Author]
        }
      `,
      resolvers: {
        Book: {
          authors: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().authors;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          id
          authors {
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [
        { id: '0', authors: null },
        { id: '1', authors: [{ id: '2', name: 'A2' }] },
      ],
    });
  });

  it('injects nested resolveToBatch keyField deps under a parent selection', async () => {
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
          authors: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => ({ id, name: `A${id}` })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
        }
        type Library {
          id: ID!
          books: [Book]
        }
        type Query {
          library: Library
        }
      `,
      resolvers: {
        Query: {
          library: () => ({
            id: 'L1',
            books: [{ id: '0', authorId: '1' }],
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
          },
        ],
      },
    };
    // Client omits authorId; nested dep registration must inject it under books.
    const document = parse(/* GraphQL */ `
      {
        library {
          books {
            id
            author {
              id
              name
            }
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      library: {
        books: [{ id: '0', author: { id: '1', name: 'A1' } }],
      },
    });
  });

  it('injects resolveToBatch keyField deps through nested named fragments', async () => {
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
          authors: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => ({ id, name: `A${id}` })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
        }
        type Library {
          id: ID!
          books: [Book]
        }
        type Query {
          library: Library
        }
      `,
      resolvers: {
        Query: {
          library: () => ({
            id: 'L1',
            books: [{ id: '0', authorId: '1' }],
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        library {
          books {
            ...BookFields
          }
        }
      }
      fragment BookFields on Book {
        id
        author {
          id
          name
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      library: {
        books: [{ id: '0', author: { id: '1', name: 'A1' } }],
      },
    });
  });

  // reproduction-9435: gateway-local field under a non-local list path
  // (TargetQuery.targets[] -> TargetType.complexDataItem @resolveTo).
  it('plans deeper locals under non-local nested list paths', async () => {
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: authors,
          executor: createDefaultExecutor(authors),
        },
      ],
      typeDefs: /* GraphQL */ `
        type TargetType {
          id: String
        }
        type TargetQuery {
          targets: [TargetType]
        }
        type GroupQuery {
          targetQuery: TargetQuery
        }
        extend type Query {
          Group: GroupQuery!
        }
        extend type TargetType {
          label: String
        }
      `,
      resolvers: {
        Query: {
          Group: () => 'Query',
        },
        GroupQuery: {
          targetQuery: () => ({
            targets: [{ id: 'full' }, { id: 'empty' }],
          }),
        },
        TargetType: {
          label: (root: { id?: string }) => (root.id === 'full' ? 'ok' : null),
        },
      },
    });

    const stitchingInfo = getStitchingInfo(schema)!;
    expect(stitchingInfo.localFields.get('TargetType')?.has('label')).toBe(true);

    const document = parse(/* GraphQL */ `
      {
        Group {
          targetQuery {
            targets {
              id
              label
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const hasLabelIsland = (n: any): boolean => {
      if (!n) return false;
      if (n.kind === 'Island' && n.fieldNode?.name?.value === 'label') return true;
      if (n.continue && hasLabelIsland(n.continue)) return true;
      if (n.nodes) return n.nodes.some(hasLabelIsland);
      return false;
    };
    expect(hasLabelIsland(planTree(plan))).toBe(true);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      Group: {
        targetQuery: {
          targets: [
            { id: 'full', label: 'ok' },
            { id: 'empty', label: null },
          ],
        },
      },
    });
  });

  it('plans nested additionalResolvers as Island under a Fetch path', async () => {
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          title: String
          authorId: ID!
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [
            { id: 'b1', title: 'Dune', authorId: 'a1' },
            { id: 'b2', title: 'Neuromancer', authorId: 'a2' },
          ],
        },
      },
    });
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String
        }
        type Query {
          authors(ids: [ID!]!): [Author]!
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => ({ id, name: `Author ${id}` })),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: books,
          executor: createDefaultExecutor(books),
        },
        {
          schema: authors,
          executor: createDefaultExecutor(authors),
          merge: {
            Author: {
              fieldName: 'authors',
              selectionSet: '{ id }',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ ids }),
            },
          },
          batch: true,
        },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: {
            selectionSet: '{ authorId }',
            resolve: (book: { authorId: string }) => ({ id: book.authorId }),
          },
        },
      },
    });

    const stitchingInfo = getStitchingInfo(schema)!;
    expect(stitchingInfo.localFields.get('Book')?.has('author')).toBe(true);

    const document = parse(/* GraphQL */ `
      {
        books {
          title
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());

    const hasNestedAuthorIsland = (n: any): boolean => {
      if (!n) return false;
      if (
        n.kind === 'Island' &&
        n.parentTypeName === 'Book' &&
        n.fieldNode?.name?.value === 'author' &&
        Array.isArray(n.flattenPaths)
      ) {
        return true;
      }
      if (n.nodes) return n.nodes.some(hasNestedAuthorIsland);
      if (n.continue) return hasNestedAuthorIsland(n.continue);
      if (n.ifClause || n.elseClause) {
        return hasNestedAuthorIsland(n.ifClause) || hasNestedAuthorIsland(n.elseClause);
      }
      return false;
    };
    expect(hasNestedAuthorIsland(planTree(plan))).toBe(true);

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      books: [
        { title: 'Dune', author: { id: 'a1', name: 'Author a1' } },
        { title: 'Neuromancer', author: { id: 'a2', name: 'Author a2' } },
      ],
    });
  });
});

describe('backbone performance smoke', () => {
  const authors = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type User {
        id: ID!
        email: String
      }
      type Query {
        userById(id: ID!): User
      }
    `,
    resolvers: {
      Query: {
        userById: (_: unknown, { id }: { id: string }) => ({
          id,
          email: `${id}@ex.com`,
        }),
      },
    },
  });
  const chirps = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Chirp {
        id: ID!
        text: String
      }
      type User {
        id: ID!
        chirps: [Chirp]
      }
      type Query {
        userById(id: ID!): User
      }
    `,
    resolvers: {
      Query: {
        userById: (_: unknown, { id }: { id: string }) => ({ id }),
      },
      User: {
        chirps: (u: { id: string }) => [{ id: `c-${u.id}`, text: 'hello' }],
      },
    },
  });

  const schema = stitchSchemas({
    subschemas: [
      {
        schema: chirps,
        executor: createDefaultExecutor(chirps),
        merge: {
          User: {
            fieldName: 'userById',
            args: (o: { id: string }) => ({ id: o.id }),
            selectionSet: '{ id }',
          },
        },
        batch: true,
      },
      {
        schema: authors,
        executor: createDefaultExecutor(authors),
        merge: {
          User: {
            fieldName: 'userById',
            args: (o: { id: string }) => ({ id: o.id }),
            selectionSet: '{ id }',
          },
        },
        batch: true,
      },
    ],
  });

  const document = parse(/* GraphQL */ `
    query ($id: ID!) {
      userById(id: $id) {
        id
        email
        chirps {
          id
          text
        }
      }
    }
  `);

  async function measure(label: string, run: () => Promise<unknown>) {
    // warmup
    for (let i = 0; i < 50; i++) await run();
    const n = 200;
    const t0 = performance.now();
    for (let i = 0; i < n; i++) await run();
    const ms = performance.now() - t0;
    return { label, hz: (n / ms) * 1000, meanMs: ms / n };
  }

  it('planned execute returns the expected entity graph on this microbench', async () => {
    const planned = getBackboneExecutorBySchema(schema);
    const request = {
      document,
      variables: { id: '1' },
      context: {},
    };

    const plannedStats = await measure('planned', () => Promise.resolve(planned(request)));
    const result = (await planned(request)) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      userById: {
        id: '1',
        email: '1@ex.com',
        chirps: [{ id: 'c-1', text: 'hello' }],
      },
    });
    // Cached plan path should stay in a tight per-request budget on this microbench.
    expect(plannedStats.meanMs).toBeLessThan(50);
  });
});

function countFetches(node: PlanDraftNode): {
  root: number;
  entity: number;
  island: number;
} {
  const acc = { root: 0, entity: 0, island: 0 };
  const walk = (n: PlanDraftNode) => {
    if (n.kind === 'Fetch') {
      if (n.rootField) acc.root++;
      else acc.entity++;
    } else if (n.kind === 'Island') {
      acc.island++;
      if (n.continue) walk(n.continue);
    } else if (n.kind === 'Sequence' || n.kind === 'Parallel') {
      for (const c of n.nodes) walk(c);
    } else if (n.kind === 'Condition') {
      if (n.ifClause) walk(n.ifClause);
      if (n.elseClause) walk(n.elseClause);
    } else if (n.kind === 'BatchFetch') {
      acc.entity += n.aliases.length;
    }
  };
  walk(node);
  return acc;
}

function listFetches(node: PlanDraftNode): string[] {
  const out: string[] = [];
  const walk = (n: PlanDraftNode) => {
    if (n.kind === 'Fetch') {
      const kind = n.rootField ? 'root' : 'entity';
      const sel = print(n.selectionSet).replace(/\s+/g, ' ').trim();
      out.push(`${kind}:${n.entityTypeName ?? n.rootField?.name.value} ${sel}`);
    } else if (n.kind === 'Island') {
      out.push(`island:${n.fieldNode.name.value}`);
      if (n.continue) walk(n.continue);
    } else if (n.kind === 'Sequence' || n.kind === 'Parallel') {
      for (const c of n.nodes) walk(c);
    } else if (n.kind === 'Condition') {
      if (n.ifClause) walk(n.ifClause);
      if (n.elseClause) walk(n.elseClause);
    }
  };
  walk(node);
  return out;
}

describe('backbone plan quality', () => {
  const authors = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type User {
        id: ID!
        email: String
      }
      type Query {
        userById(id: ID!): User
        users: [User]
      }
    `,
    resolvers: {
      Query: {
        userById: (_: unknown, { id }: { id: string }) => ({
          id,
          email: `${id}@ex.com`,
        }),
        users: () => [{ id: '1', email: '1@ex.com' }],
      },
    },
  });

  const chirps = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Chirp {
        id: ID!
        text: String
      }
      type User {
        id: ID!
        chirps: [Chirp]
      }
      type Query {
        userById(id: ID!): User
      }
    `,
    resolvers: {
      Query: {
        userById: (_: unknown, { id }: { id: string }) => ({ id }),
      },
      User: {
        chirps: (u: { id: string }) => [{ id: `c-${u.id}`, text: 'hello' }],
      },
    },
  });

  const schema = stitchSchemas({
    subschemas: [
      {
        schema: chirps,
        executor: createDefaultExecutor(chirps),
        merge: {
          User: {
            fieldName: 'userById',
            args: (o: { id: string }) => ({ id: o.id }),
            selectionSet: '{ id }',
          },
        },
        batch: true,
      },
      {
        schema: authors,
        executor: createDefaultExecutor(authors),
        merge: {
          User: {
            fieldName: 'userById',
            args: (o: { id: string }) => ({ id: o.id }),
            selectionSet: '{ id }',
          },
        },
        batch: true,
      },
    ],
  });

  it('plans a single root fetch + one entity fetch for cross-subgraph User fields', () => {
    const document = parse(/* GraphQL */ `
      query ($id: ID!) {
        userById(id: $id) {
          id
          email
          chirps {
            id
            text
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incomplete).toBe(false);
    const counts = countFetches(planTree(plan));
    // Shared root `userById`: either Parallel roots (chirps + authors) with no
    // entity node, or 1 root + 1 entity - both are acceptable coverage shapes.
    expect(counts.island).toBe(0);
    expect(counts.root + counts.entity).toBeGreaterThanOrEqual(2);
    expect(counts.root).toBeGreaterThanOrEqual(1);
    const fetches = listFetches(planTree(plan));
    expect(fetches.some(f => f.includes('email'))).toBe(true);
    expect(fetches.some(f => f.includes('chirps'))).toBe(true);
  });

  it('plans parallel root fetches for independent root fields', () => {
    const document = parse(/* GraphQL */ `
      {
        users {
          id
          email
        }
        userById(id: "1") {
          id
          chirps {
            text
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incomplete).toBe(false);
    const counts = countFetches(planTree(plan));
    expect(counts.root).toBeGreaterThanOrEqual(2);
  });

  it('plans nested chirps.author.email entity node (typeMerging remnant)', () => {
    // Available already has author { id } under chirps; remnant author { email }
    // must not be dropped just because the field name `author` is covered.
    const chirpSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Chirp {
          id: ID!
          author: User
        }
        type User {
          id: ID!
          chirps: [Chirp]
        }
        type Query {
          userById(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          userById: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        User: {
          chirps: (u: { id: string }) => [{ id: `c-${u.id}`, author: { id: u.id } }],
        },
        Chirp: {
          author: (c: { author: { id: string } }) => c.author,
        },
      },
    });
    const authorSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          email: String
        }
        type Query {
          userById(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          userById: (_: unknown, { id }: { id: string }) => ({
            id,
            email: `${id}@ex.com`,
          }),
        },
      },
    });
    const stitched = stitchSchemas({
      subschemas: [
        {
          schema: chirpSchema,
          executor: createDefaultExecutor(chirpSchema),
          merge: {
            User: {
              fieldName: 'userById',
              args: (o: { id: string }) => ({ id: o.id }),
              selectionSet: '{ id }',
            },
          },
          batch: true,
        },
        {
          schema: authorSchema,
          executor: createDefaultExecutor(authorSchema),
          merge: {
            User: {
              fieldName: 'userById',
              args: (o: { id: string }) => ({ id: o.id }),
              selectionSet: '{ id }',
            },
          },
          batch: true,
        },
      ],
    });
    const document = parse(/* GraphQL */ `
      {
        userById(id: "5") {
          chirps {
            id
            author {
              email
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(stitched, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const fetches = listFetches(planTree(plan));
    expect(fetches.some(f => f.includes('email'))).toBe(true);
    function walkEntity(n: PlanDraftNode, out: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>>) {
      if (n.kind === 'Fetch' && n.entityTypeName === 'User') out.push(n);
      else if (n.kind === 'Parallel' || n.kind === 'Sequence') {
        for (const c of n.nodes) walkEntity(c, out);
      } else if (n.kind === 'Island' && n.continue) walkEntity(n.continue, out);
    }
    const entity: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>> = [];
    walkEntity(planTree(plan), entity);
    expect(
      entity.some(
        f =>
          JSON.stringify(f.flattenPaths).includes('chirps') &&
          JSON.stringify(f.flattenPaths).includes('author') &&
          print(f.selectionSet).includes('email'),
      ),
    ).toBe(true);
  });

  describe('single-subschema passthrough', () => {
    it('stamps passthrough and forwards the client document on direct execute', async () => {
      const documents: unknown[] = [];
      const remote = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            hello: String
            ping(id: ID!): String
          }
        `,
        resolvers: {
          Query: {
            hello: () => 'world',
            ping: (_: unknown, { id }: { id: string }) => `pong:${id}`,
          },
        },
      });
      let hopCount = 0;
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: remote,
            executor: async req => {
              hopCount += 1;
              documents.push(req.document);
              return createDefaultExecutor(remote)(req);
            },
          },
        ],
      });
      const document = parse(/* GraphQL */ `
        query PassthroughQ($id: ID!) {
          hello
          ping(id: $id)
        }
      `);
      const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incomplete).toBe(false);
      expect(plan.passthrough).toBeDefined();
      expect(plan.passthrough?.subschema.schema).toBe(remote);

      const result = await exec(getBackboneExecutorBySchema(schema), {
        document,
        variables: { id: '7' },
        context: {},
      });
      expect(result.errors).toBeUndefined();
      expect(result.data).toEqual({ hello: 'world', ping: 'pong:7' });
      // One subgraph call with the original client document (not a rewritten hop doc).
      expect(hopCount).toBe(1);
      expect(documents[0]).toBe(document);
    });

    it('does not passthrough when root-proxy info is present', async () => {
      const remote = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            hello: String
          }
        `,
        resolvers: { Query: { hello: () => 'world' } },
      });
      let hopCount = 0;
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: remote,
            executor: async req => {
              hopCount += 1;
              return createDefaultExecutor(remote)(req);
            },
          },
        ],
      });
      const document = parse(/* GraphQL */ `
        {
          hello
        }
      `);
      const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.passthrough).toBeDefined();

      const result = await executeQueryPlan(schema, plan, {
        document,
        variables: {},
        context: {},
        info: {
          schema,
          operation: document.definitions[0],
          variableValues: {},
        } as any,
      });
      expect((result as ExecutionResult).data).toEqual({ hello: 'world' });
      // Root-proxy path keeps stitch execute (may still be one hop, but not
      // the passthrough shortcut that requires info == null).
      expect(hopCount).toBeGreaterThanOrEqual(1);
      // Re-run direct: still works and uses passthrough.
      hopCount = 0;
      const direct = await executeQueryPlan(schema, plan, {
        document,
        variables: {},
        context: {},
      });
      expect((direct as ExecutionResult).data).toEqual({ hello: 'world' });
      expect(hopCount).toBe(1);
    });

    it('does not stamp passthrough when a second subschema is required', () => {
      const document = parse(/* GraphQL */ `
        {
          userById(id: "1") {
            email
            chirps {
              text
            }
          }
        }
      `);
      const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incomplete).toBe(false);
      expect(plan.passthrough).toBeUndefined();
    });

    it('does not forward a gateway field that a literal directive removes', async () => {
      const remote = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            part: Part
          }
          type Part {
            name: String
            box: Box
          }
          type Box {
            size: Int
          }
        `,
        resolvers: { Query: { part: () => ({ name: 'Bolt', box: { size: 1 } }) } },
      });
      const documents: string[] = [];
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: remote,
            executor: async req => {
              documents.push(print(req.document).replace(/\s+/g, ' '));
              return createDefaultExecutor(remote)(req);
            },
          },
        ],
        typeDefs: /* GraphQL */ `
          extend type Part {
            bare: String
          }
          extend type Box {
            bare: String
          }
        `,
        resolvers: { Part: { bare: () => 'part' }, Box: { bare: () => 'box' } },
      });
      const run = (source: string) =>
        exec(getBackboneExecutorBySchema(schema), { document: parse(source), context: {} });

      expect(await run(`{ part { name bare @include(if: false) } }`)).toEqual({
        data: { part: { name: 'Bolt' } },
      });
      expect(
        await run(`{ part { name box { size ...B @skip(if: true) } } } fragment B on Box { bare }`),
      ).toEqual({
        data: { part: { name: 'Bolt', box: { size: 1 } } },
      });
      expect(documents).toEqual(['{ part { name } }', '{ part { name box { __typename size } } }']);

      const withoutGatewayFields = parse(`{ part { name box { size } } }`);
      const plan = buildQueryPlan(
        schema,
        withoutGatewayFields.definitions[0] as any,
        {},
        undefined,
      );
      expect(plan.passthrough).toBeDefined();
    });

    it('does not stamp passthrough for mutations or non-null projection fields', () => {
      const remote = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            hello: String!
          }
          type Mutation {
            setHello(v: String): String
          }
        `,
        resolvers: {
          Query: { hello: () => 'world' },
          Mutation: { setHello: (_: unknown, { v }: { v?: string }) => v ?? null },
        },
      });
      const schema = stitchSchemas({
        subschemas: [{ schema: remote, executor: createDefaultExecutor(remote) }],
      });
      const queryPlan = buildQueryPlan(
        schema,
        parse(`{ hello }`).definitions[0] as any,
        {},
        undefined,
      );
      // Non-null output needs gateway projection (null bubbling).
      expect(queryPlan.passthrough).toBeUndefined();

      const mutationPlan = buildQueryPlan(
        schema,
        parse(`mutation { setHello(v: "x") }`).definitions[0] as any,
        {},
        undefined,
      );
      expect(mutationPlan.passthrough).toBeUndefined();
    });

    it('forwards only used variables on the passthrough hop', async () => {
      let seenVariables: Record<string, unknown> | undefined;
      const remote = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            ping(n: Int): String
          }
        `,
        resolvers: { Query: { ping: () => 'pong' } },
      });
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: remote,
            executor: async req => {
              seenVariables = req.variables as Record<string, unknown> | undefined;
              return createDefaultExecutor(remote)(req);
            },
          },
        ],
      });
      const document = parse(/* GraphQL */ `
        query ($n: Int, $unused: Int) {
          ping(n: $n)
        }
      `);
      const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.passthrough).toBeDefined();
      const result = await exec(getBackboneExecutorBySchema(schema), {
        document,
        variables: { n: 1, unused: 'bad' },
        context: {},
      });
      expect(result.errors).toBeUndefined();
      expect(result.data).toEqual({ ping: 'pong' });
      expect(seenVariables).toEqual({ n: 1 });
      expect(seenVariables).not.toHaveProperty('unused');
    });

    it('locates thrown hop errors at each root field path', async () => {
      const remote = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            hello: String
            ping: String
          }
        `,
        resolvers: {
          Query: {
            hello: () => 'world',
            ping: () => 'pong',
          },
        },
      });
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: remote,
            executor: async () => {
              throw new GraphQLError('The operation was aborted due to timeout', {
                extensions: {
                  code: 'GATEWAY_TIMEOUT',
                  http: { status: 504 },
                },
              });
            },
          },
        ],
      });
      const document = parse(/* GraphQL */ `
        {
          hello
          alias: ping
        }
      `);
      const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.passthrough).toBeDefined();
      const result = await exec(getBackboneExecutorBySchema(schema), {
        document,
        variables: {},
        context: {},
      });
      expect(result.data).toEqual({ hello: null, alias: null });
      expect(result.errors).toHaveLength(2);
      expect(result.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            message: 'The operation was aborted due to timeout',
            path: ['hello'],
            extensions: expect.objectContaining({ code: 'GATEWAY_TIMEOUT' }),
            locations: [
              expect.objectContaining({ line: expect.any(Number), column: expect.any(Number) }),
            ],
          }),
          expect.objectContaining({
            message: 'The operation was aborted due to timeout',
            path: ['alias'],
            extensions: expect.objectContaining({ code: 'GATEWAY_TIMEOUT' }),
          }),
        ]),
      );
    });

    it('skips inactive @skip roots and keeps a pre-pathed throw once', async () => {
      const remote = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            hello: String
            ping: String
          }
        `,
        resolvers: {
          Query: {
            hello: () => 'world',
            ping: () => 'pong',
          },
        },
      });
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: remote,
            executor: async () => {
              throw new GraphQLError('failed', { path: ['hello'] });
            },
          },
        ],
      });
      const document = parse(/* GraphQL */ `
        query ($s: Boolean!) {
          hello
          alias: ping @skip(if: $s)
        }
      `);
      const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.passthrough).toBeDefined();
      const skipped = await exec(getBackboneExecutorBySchema(schema), {
        document,
        variables: { s: true },
        context: {},
      });
      expect(skipped.data).toEqual({ hello: null });
      expect(skipped.data).not.toHaveProperty('alias');
      expect(skipped.errors).toHaveLength(1);
      expect(skipped.errors?.[0]).toMatchObject({
        message: 'failed',
        path: ['hello'],
      });

      const both = await exec(getBackboneExecutorBySchema(schema), {
        document,
        variables: { s: false },
        context: {},
      });
      // Pre-pathed throw is kept once; both active roots are still nulled.
      expect(both.data).toEqual({ hello: null, alias: null });
      expect(both.errors).toHaveLength(1);
      expect(both.errors?.[0]).toMatchObject({
        message: 'failed',
        path: ['hello'],
      });

      const schemaAliasPath = stitchSchemas({
        subschemas: [
          {
            schema: remote,
            executor: async () => {
              throw new GraphQLError('failed', { path: ['alias'] });
            },
          },
        ],
      });
      const aliasPathed = await exec(getBackboneExecutorBySchema(schemaAliasPath), {
        document,
        variables: { s: false },
        context: {},
      });
      expect(aliasPathed.data).toEqual({ hello: null, alias: null });
      expect(aliasPathed.errors).toHaveLength(1);
      expect(aliasPathed.errors?.[0]).toMatchObject({
        message: 'failed',
        path: ['alias'],
      });
      // Location comes from the alias field AST, not the first root (hello).
      expect(aliasPathed.errors?.[0]?.locations?.[0]?.line).toBeGreaterThan(
        both.errors?.[0]?.locations?.[0]?.line ?? 0,
      );
    });

    // Gateway upstream-retry / empty-body HTTP: hop returns a GraphQL result
    // (not a throw) with pathless errors. Passthrough must locate like lean
    // pushResultErrors so clients still see path + field nulls.
    it('locates pathless hop result errors onto root fields (gateway retry parity)', async () => {
      const remote = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            hello: String
          }
        `,
        resolvers: {
          Query: {
            hello: () => 'world',
          },
        },
      });
      const schema = stitchSchemas({
        subschemas: [
          {
            name: 'upstream',
            schema: remote,
            executor: async () => ({
              errors: [
                new GraphQLError('Error in attempt 3', {
                  extensions: {
                    code: 'DOWNSTREAM_SERVICE_ERROR',
                    serviceName: 'upstream',
                  },
                }),
              ],
            }),
          },
        ],
      });
      const document = parse(/* GraphQL */ `
        {
          hello
        }
      `);
      const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.passthrough).toBeDefined();
      const result = await exec(getBackboneExecutorBySchema(schema), {
        document,
        variables: {},
        context: {},
      });
      expect(result).toEqual(
        expect.objectContaining({
          data: { hello: null },
          errors: [
            expect.objectContaining({
              message: 'Error in attempt 3',
              path: ['hello'],
              extensions: expect.objectContaining({
                code: 'DOWNSTREAM_SERVICE_ERROR',
                serviceName: 'upstream',
              }),
            }),
          ],
        }),
      );
    });

    it('locates empty-body RESPONSE_VALIDATION_FAILED onto roots (gateway OTEL parity)', async () => {
      const remote = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Query {
            hello: String
          }
        `,
        resolvers: {
          Query: {
            hello: () => 'world',
          },
        },
      });
      const schema = stitchSchemas({
        subschemas: [
          {
            name: 'upstream',
            schema: remote,
            executor: async () => ({
              errors: [
                new GraphQLError('No response returned', {
                  extensions: { code: 'RESPONSE_VALIDATION_FAILED' },
                }),
              ],
            }),
          },
        ],
      });
      const document = parse(/* GraphQL */ `
        query testOperation {
          hello
        }
      `);
      expect(
        buildQueryPlan(schema, document.definitions[0] as any, {}, undefined).passthrough,
      ).toBeDefined();
      const result = await exec(getBackboneExecutorBySchema(schema), {
        document,
        variables: {},
        context: {},
      });
      expect(result.data).toEqual({ hello: null });
      expect(result.errors).toEqual([
        expect.objectContaining({
          message: 'No response returned',
          path: ['hello'],
          extensions: expect.objectContaining({ code: 'RESPONSE_VALIDATION_FAILED' }),
        }),
      ]);
    });
  });
});
