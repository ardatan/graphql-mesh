import { Kind, parse, type SelectionSetNode } from 'graphql';
import { createDefaultExecutor, OBJECT_SUBSCHEMA_SYMBOL } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionResult } from '@graphql-tools/utils';
import { compileStitchPlanProgram } from '../../src/backbone/compileProgram.js';
import { executeDataflowPlan } from '../../src/backbone/executeStitchPlan.js';
import { buildStitchPlan } from '../../src/backbone/index.js';
import type { BackboneExecutionContext, StitchPlanNode } from '../../src/backbone/types.js';
import { stitchSchemas } from '../../src/stitchSchemas.js';
import { planTree } from './planTree';

/**
 * Root Fetch runs `unwrapNullabilityAliases`, which used to deep-copy every
 * plain object and break subgraph-shared references. These fixtures seed
 * `ctx.data` directly with one shared Item at two response positions so
 * `forkEntityAtGatewayPath` is exercised regardless of unwrap behavior.
 */

function collectEntityHops(
  node: StitchPlanNode,
  out: Array<Extract<StitchPlanNode, { kind: 'Fetch' | 'BatchFetch' }>> = [],
): Array<Extract<StitchPlanNode, { kind: 'Fetch' | 'BatchFetch' }>> {
  if (node.kind === 'Fetch' && node.entityTypeName) {
    out.push(node);
  } else if (node.kind === 'BatchFetch') {
    out.push(node);
  } else if (node.kind === 'Parallel' || node.kind === 'Sequence') {
    for (const child of node.nodes) {
      collectEntityHops(child, out);
    }
  } else if (node.kind === 'Condition') {
    if (node.ifClause) {
      collectEntityHops(node.ifClause, out);
    }
    if (node.elseClause) {
      collectEntityHops(node.elseClause, out);
    }
  } else if (node.kind === 'Island' && node.continue) {
    collectEntityHops(node.continue, out);
  }
  return out;
}

async function awaitPlan(job: ReturnType<typeof executeDataflowPlan>): Promise<void> {
  if (job != null && typeof (job as PromiseLike<void>).then === 'function') {
    await job;
  }
}

describe('fromContext entity forks (plan fixtures with shared ctx.data)', () => {
  it.each([
    { name: 'original context group finishes last', delayUsdMs: 30, delayGbpMs: 0 },
    { name: 'fork context group finishes last', delayUsdMs: 0, delayGbpMs: 30 },
  ])(
    'contextual writes do not leak across shared-parent forks ($name)',
    async ({ delayUsdMs, delayGbpMs }) => {
      const subgraph = makeExecutableSchema({
        typeDefs: /* GraphQL */ `
          type Item {
            id: ID!
            label(code: String): String
          }
          type Bag {
            id: ID!
            currency: String
            item: Item
          }
          type Query {
            bags: [Bag]
            itemById(id: ID!): Item
          }
        `,
        resolvers: {
          Query: {
            bags: () => [],
            itemById: (_: unknown, { id }: { id: string }) => ({
              __typename: 'Item',
              id,
            }),
          },
          Item: {
            label: (_: unknown, { code }: { code?: string }) => `label:${code}`,
          },
        },
      });
      const baseExec = createDefaultExecutor(subgraph);
      const delayedExec: typeof baseExec = async req => {
        const vars = (req.variables ?? {}) as Record<string, unknown>;
        const code = Object.values(vars).find(v => v === 'USD' || v === 'GBP');
        const delay = code === 'USD' ? delayUsdMs : code === 'GBP' ? delayGbpMs : 0;
        if (delay > 0) {
          await new Promise(resolve => setTimeout(resolve, delay));
        }
        return baseExec(req);
      };
      const schema = stitchSchemas({
        subschemas: [
          {
            schema: subgraph,
            executor: delayedExec,
            merge: {
              Item: {
                selectionSet: '{ id }',
                fieldName: 'itemById',
                key: ({ id }: { id: string }) => id,
                argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
                fields: {
                  label: {
                    selectionSet: '{ id }',
                    computed: true,
                    contextArguments: [
                      {
                        context: 'bagContext',
                        name: 'code',
                        type: 'String',
                        selection: '{ currency }',
                      },
                    ],
                  },
                },
              },
            },
          },
        ],
        contextProviders: { bagContext: ['Bag'] },
      });

      const document = parse(`{
        bags {
          currency
          item { label }
        }
      }`);
      const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
      expect(plan.incompleteReasons).toEqual(new Set());
      const contextHops = collectEntityHops(planTree(plan)).filter(
        hop => hop.kind === 'Fetch' && hop.contextArguments?.length,
      );
      expect(contextHops.length).toBeGreaterThan(0);
      for (const hop of contextHops) {
        if (hop.kind !== 'Fetch') {
          continue;
        }
        expect(hop.document).toBeDefined();
        expect(JSON.stringify(hop.document)).toContain(hop.contextArguments![0]!.variableName);
        for (const name of hop.variableNames ?? []) {
          expect(name.startsWith('__context_')).toBe(false);
          expect(name).not.toBe(hop.mergeVariableName);
        }
        expect(hop.contextPathBinds?.paths.length).toBe(hop.flattenPaths?.length);
      }
      expect(plan.plan?.hops.length).toBe(plan.plan?.schedule.waits.length);
      expect(plan.entityReusePlanIndex).toBeDefined();

      // Two response positions share one Item object in ctx.data (real fork).
      const sharedItem: Record<string, any> = { __typename: 'Item', id: 'i1' };
      const bagsSubschema = (planTree(plan) as any).subschema
        ? (planTree(plan) as any).subschema
        : collectEntityHops(planTree(plan))[0]!.subschema;
      sharedItem[OBJECT_SUBSCHEMA_SYMBOL as any] = bagsSubschema;

      const ctx: BackboneExecutionContext = {
        schema,
        document,
        operation: plan.operation,
        fragments: plan.fragments,
        variableValues: {},
        contextValue: {},
        rootValue: undefined,
        data: {
          bags: [
            {
              __typename: 'Bag',
              id: 'b1',
              currency: 'USD',
              item: sharedItem,
            },
            {
              __typename: 'Bag',
              id: 'b2',
              currency: 'GBP',
              item: sharedItem,
            },
          ],
        },
        errors: [],
        entityByRepHash: new Map(),
      };
      expect(ctx.data.bags[0].item).toBe(ctx.data.bags[1].item);

      const entityHops = collectEntityHops(planTree(plan));
      expect(entityHops.some(h => h.kind === 'Fetch' && h.contextArguments?.length)).toBe(true);
      const isolatedRoot: StitchPlanNode = {
        kind: 'Parallel',
        nodes: entityHops.map((hop, i) => ({
          ...hop,
          id: `fork-${i}`,
          dependsOn: [],
          completesIds: [`fork-${i}`],
        })),
      };

      await awaitPlan(executeDataflowPlan(compileStitchPlanProgram(isolatedRoot), ctx));

      expect(ctx.errors).toEqual([]);
      // Fork must have split the shared identity.
      expect(ctx.data.bags[0].item).not.toBe(ctx.data.bags[1].item);
      expect(ctx.data.bags[0].item.label).toBe('label:USD');
      expect(ctx.data.bags[1].item.label).toBe('label:GBP');
    },
  );

  it('delayed ordinary Fetch still reaches forked shared parents', async () => {
    // Force ordinary to collect the shared parent BEFORE contextual forks:
    // contextual executor waits until ordinary has started (and still sees the
    // pre-fork shared Item). Ordinary then stays in flight while contextual forks.
    let releaseContextual!: () => void;
    const contextualGate = new Promise<void>(resolve => {
      releaseContextual = resolve;
    });
    let ordinaryStarted = false;
    let ordinarySawSharedParent = false;

    const bagsSubgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
          label(code: String): String
        }
        type Bag {
          id: ID!
          currency: String
          item: Item
        }
        type Query {
          bags: [Bag]
          itemById(id: ID!): Item
        }
      `,
      resolvers: {
        Query: {
          bags: () => [],
          itemById: (_: unknown, { id }: { id: string }) => ({ __typename: 'Item', id }),
        },
        Item: {
          label: (_: unknown, { code }: { code?: string }) => `label:${code}`,
        },
      },
    });
    const catalogSubgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
          title: String
        }
        type Query {
          itemsByIds(ids: [ID!]!): [Item]
        }
      `,
      resolvers: {
        Query: {
          itemsByIds: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => ({ __typename: 'Item', id, title: 'shared-title' })),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: bagsSubgraph,
          executor: createDefaultExecutor(bagsSubgraph),
          merge: {
            Item: {
              selectionSet: '{ id }',
              fieldName: 'itemById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'bagContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
          },
        },
        {
          schema: catalogSubgraph,
          executor: createDefaultExecutor(catalogSubgraph),
          merge: {
            Item: {
              selectionSet: '{ id }',
              fieldName: 'itemsByIds',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ ids }),
              fields: {
                title: {
                  selectionSet: '{ id }',
                  computed: true,
                },
              },
            },
          },
        },
      ],
      contextProviders: { bagContext: ['Bag'] },
    });

    const document = parse(`{
      bags {
        currency
        item { title label }
      }
    }`);
    const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());

    const sharedItem: Record<string, any> = { __typename: 'Item', id: 'i1' };
    const entityHops = collectEntityHops(planTree(plan));
    const labelHop = entityHops.find(
      h => h.kind === 'Fetch' && h.contextArguments?.length,
    ) as Extract<StitchPlanNode, { kind: 'Fetch' }>;
    const titleHop = entityHops.find(
      h =>
        h.kind === 'Fetch' &&
        h.entityTypeName === 'Item' &&
        !(h as Extract<StitchPlanNode, { kind: 'Fetch' }>).contextArguments?.length,
    ) as Extract<StitchPlanNode, { kind: 'Fetch' }>;
    expect(labelHop).toBeDefined();
    expect(titleHop).toBeDefined();
    sharedItem[OBJECT_SUBSCHEMA_SYMBOL as any] = labelHop.subschema;

    const ctx: BackboneExecutionContext = {
      schema,
      document,
      operation: plan.operation,
      fragments: plan.fragments,
      variableValues: {},
      contextValue: {},
      rootValue: undefined,
      data: {
        bags: [
          { __typename: 'Bag', id: 'b1', currency: 'USD', item: sharedItem },
          { __typename: 'Bag', id: 'b2', currency: 'GBP', item: sharedItem },
        ],
      },
      errors: [],
      entityByRepHash: new Map(),
    };
    expect(ctx.data.bags[0].item).toBe(ctx.data.bags[1].item);

    // Parallel starts nodes in array order. Put ordinary first so it collects
    // the shared parent before contextual prep forks.
    const orderedHops = [titleHop, ...entityHops.filter(h => h !== titleHop)];

    const titleBase = titleHop.subschema.executor!;
    titleHop.subschema.executor = (async req => {
      ordinaryStarted = true;
      // Collected before fork: both positions still point at sharedItem.
      ordinarySawSharedParent =
        ctx.data.bags[0].item === sharedItem && ctx.data.bags[1].item === sharedItem;
      releaseContextual();
      await new Promise<void>(resolve => setTimeout(resolve, 30));
      return titleBase(req);
    }) as typeof titleBase;

    const labelBase = labelHop.subschema.executor!;
    labelHop.subschema.executor = (async req => {
      await contextualGate;
      expect(ordinaryStarted).toBe(true);
      return labelBase(req);
    }) as typeof labelBase;

    const isolatedRoot: StitchPlanNode = {
      kind: 'Parallel',
      nodes: orderedHops.map((hop, i) => ({
        ...hop,
        id: `fork-${i}`,
        dependsOn: [],
        completesIds: [`fork-${i}`],
      })),
    };

    await awaitPlan(executeDataflowPlan(compileStitchPlanProgram(isolatedRoot), ctx));

    expect(ordinaryStarted).toBe(true);
    expect(ordinarySawSharedParent).toBe(true);
    expect(ctx.errors).toEqual([]);
    expect(ctx.data.bags[0].item).not.toBe(ctx.data.bags[1].item);
    expect(ctx.data.bags[0].item).toMatchObject({
      label: 'label:USD',
      title: 'shared-title',
    });
    expect(ctx.data.bags[1].item).toMatchObject({
      label: 'label:GBP',
      title: 'shared-title',
    });
  });

  it('e2e shared subgraph ref survives unwrap into distinct context forks', async () => {
    // Complements the seeded fixtures: subgraph returns one shared Item; unwrap
    // must preserve identity so the gateway still forks.
    const { getBackboneExecutorBySchema } = await import('../../src/backbone/index.js');
    const sharedItem = { __typename: 'Item', id: 'i1' };
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
          label(code: String): String
        }
        type Bag {
          id: ID!
          currency: String
          item: Item
        }
        type Query {
          bags: [Bag]
          itemById(id: ID!): Item
        }
      `,
      resolvers: {
        Query: {
          bags: () => [
            { id: 'b1', currency: 'USD', item: sharedItem },
            { id: 'b2', currency: 'GBP', item: sharedItem },
          ],
          itemById: (_: unknown, { id }: { id: string }) => ({ __typename: 'Item', id }),
        },
        Item: {
          label: (_: unknown, { code }: { code?: string }) => `label:${code}`,
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Item: {
              selectionSet: '{ id }',
              fieldName: 'itemById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'bagContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { bagContext: ['Bag'] },
    });
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        bags {
          currency
          item { label }
        }
      }`),
    })) as ExecutionResult;
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      bags: [
        { currency: 'USD', item: { label: 'label:USD' } },
        { currency: 'GBP', item: { label: 'label:GBP' } },
      ],
    });
  });

  it('delayed ordinary ancestor Fetch still reaches COW-cloned Bags', async () => {
    // Contextual Item fork COWs each Bag ancestor. Force the ordinary Bag hop
    // to collect pre-clone Bags first; its delayed merge must still reach the
    // live cloned ancestors via entityForks.
    let releaseContextual!: () => void;
    const contextualGate = new Promise<void>(resolve => {
      releaseContextual = resolve;
    });
    let ordinaryStarted = false;
    let ordinarySawOriginalBags = false;

    const bagsSubgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
          label(code: String): String
        }
        type Bag {
          id: ID!
          currency: String
          item: Item
        }
        type Query {
          bags: [Bag]
          itemById(id: ID!): Item
          bagById(id: ID!): Bag
        }
      `,
      resolvers: {
        Query: {
          bags: () => [],
          itemById: (_: unknown, { id }: { id: string }) => ({ __typename: 'Item', id }),
          bagById: () => ({ __typename: 'Bag', id: 'unused' }),
        },
        Item: {
          label: (_: unknown, { code }: { code?: string }) => `label:${code}`,
        },
      },
    });
    const tagsSubgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Bag {
          id: ID!
          tag: String
        }
        type Query {
          bagsByIds(ids: [ID!]!): [Bag]
        }
      `,
      resolvers: {
        Query: {
          bagsByIds: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => ({ __typename: 'Bag', id, tag: `tag-${id}` })),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: bagsSubgraph,
          executor: createDefaultExecutor(bagsSubgraph),
          merge: {
            Item: {
              selectionSet: '{ id }',
              fieldName: 'itemById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'bagContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
            Bag: {
              selectionSet: '{ id }',
              fieldName: 'bagById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
            },
          },
        },
        {
          schema: tagsSubgraph,
          executor: createDefaultExecutor(tagsSubgraph),
          merge: {
            Bag: {
              selectionSet: '{ id }',
              fieldName: 'bagsByIds',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ ids }),
              fields: {
                tag: {
                  selectionSet: '{ id }',
                  computed: true,
                },
              },
            },
          },
        },
      ],
      contextProviders: { bagContext: ['Bag'] },
    });

    const document = parse(`{
      bags {
        currency
        tag
        item { label }
      }
    }`);
    const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());

    const sharedItem: Record<string, any> = { __typename: 'Item', id: 'i1' };
    const entityHops = collectEntityHops(planTree(plan));
    const labelHop = entityHops.find(
      h => h.kind === 'Fetch' && h.contextArguments?.length,
    ) as Extract<StitchPlanNode, { kind: 'Fetch' }>;
    expect(labelHop).toBeDefined();
    sharedItem[OBJECT_SUBSCHEMA_SYMBOL as any] = labelHop.subschema;

    const bag1: Record<string, any> = {
      __typename: 'Bag',
      id: 'b1',
      currency: 'USD',
      item: sharedItem,
    };
    const bag2: Record<string, any> = {
      __typename: 'Bag',
      id: 'b2',
      currency: 'GBP',
      item: sharedItem,
    };
    const bagHop = entityHops.find(
      h =>
        h.kind === 'Fetch' &&
        h.entityTypeName === 'Bag' &&
        !(h as Extract<StitchPlanNode, { kind: 'Fetch' }>).contextArguments?.length,
    ) as Extract<StitchPlanNode, { kind: 'Fetch' }>;
    expect(bagHop).toBeDefined();
    bag1[OBJECT_SUBSCHEMA_SYMBOL as any] = bagHop.subschema;
    bag2[OBJECT_SUBSCHEMA_SYMBOL as any] = bagHop.subschema;

    const ctx: BackboneExecutionContext = {
      schema,
      document,
      operation: plan.operation,
      fragments: plan.fragments,
      variableValues: {},
      contextValue: {},
      rootValue: undefined,
      data: { bags: [bag1, bag2] },
      errors: [],
      entityByRepHash: new Map(),
    };
    expect(ctx.data.bags[0].item).toBe(ctx.data.bags[1].item);

    // Parallel starts nodes in array order. Put the ordinary Bag hop first so
    // it collects pre-clone Bags before contextual Item prep COWs ancestors.
    const orderedHops = [bagHop, ...entityHops.filter(h => h !== bagHop)];

    const bagBase = bagHop.subschema.executor!;
    bagHop.subschema.executor = (async req => {
      ordinaryStarted = true;
      ordinarySawOriginalBags = ctx.data.bags[0] === bag1 && ctx.data.bags[1] === bag2;
      releaseContextual();
      await new Promise<void>(resolve => setTimeout(resolve, 30));
      return bagBase(req);
    }) as typeof bagBase;

    const labelBase = labelHop.subschema.executor!;
    labelHop.subschema.executor = (async req => {
      await contextualGate;
      expect(ordinaryStarted).toBe(true);
      return labelBase(req);
    }) as typeof labelBase;

    const isolatedRoot: StitchPlanNode = {
      kind: 'Parallel',
      nodes: orderedHops.map((hop, i) => ({
        ...hop,
        id: `anc-${i}`,
        dependsOn: [],
        completesIds: [`anc-${i}`],
      })),
    };

    await awaitPlan(executeDataflowPlan(compileStitchPlanProgram(isolatedRoot), ctx));

    expect(ordinaryStarted).toBe(true);
    expect(ordinarySawOriginalBags).toBe(true);
    expect(ctx.errors).toEqual([]);
    // First context group keeps bag1; the second COWs bag2 when forking Item.
    // Delayed ordinary collected both pre-clone Bags — tag on the live clone
    // proves ancestor forks were registered in entityForks.
    expect(ctx.data.bags[0].item).not.toBe(ctx.data.bags[1].item);
    expect(ctx.data.bags[1]).not.toBe(bag2);
    expect(ctx.data.bags[0]).toMatchObject({
      currency: 'USD',
      tag: 'tag-b1',
      item: { label: 'label:USD' },
    });
    expect(ctx.data.bags[1]).toMatchObject({
      currency: 'GBP',
      tag: 'tag-b2',
      item: { label: 'label:GBP' },
    });
  });

  it('ordinary merge reaches live Bag after multiple contextual forks under it', async () => {
    // One Bag, one shared Item at three paths with distinct nearest providers
    // (Bag / Mid / nested Mid). Two contextual forks COW the Bag into a chain
    // bag0→bag1→bag2 while ordinary Bag.tag is in flight; tag must land on live bag2.
    let releaseContextual!: () => void;
    const contextualGate = new Promise<void>(resolve => {
      releaseContextual = resolve;
    });
    let ordinaryStarted = false;
    let capturedBag0: Record<string, any> | undefined;

    const bagsSubgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
          label(code: String): String
        }
        type Mid {
          currency: String
          item: Item
        }
        type Deep {
          mid: Mid
        }
        type Bag {
          id: ID!
          currency: String
          item: Item
          mid: Mid
          deep: Deep
        }
        type Query {
          bags: [Bag]
          itemById(id: ID!): Item
          bagById(id: ID!): Bag
        }
      `,
      resolvers: {
        Query: {
          bags: () => [],
          itemById: (_: unknown, { id }: { id: string }) => ({ __typename: 'Item', id }),
          bagById: () => ({ __typename: 'Bag', id: 'unused' }),
        },
        Item: {
          label: (_: unknown, { code }: { code?: string }) => `label:${code}`,
        },
      },
    });
    const tagsSubgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Bag {
          id: ID!
          tag: String
        }
        type Query {
          bagsByIds(ids: [ID!]!): [Bag]
        }
      `,
      resolvers: {
        Query: {
          bagsByIds: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => ({ __typename: 'Bag', id, tag: `tag-${id}` })),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: bagsSubgraph,
          executor: createDefaultExecutor(bagsSubgraph),
          merge: {
            Item: {
              selectionSet: '{ id }',
              fieldName: 'itemById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'currencyContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
            Bag: {
              selectionSet: '{ id }',
              fieldName: 'bagById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
            },
          },
        },
        {
          schema: tagsSubgraph,
          executor: createDefaultExecutor(tagsSubgraph),
          merge: {
            Bag: {
              selectionSet: '{ id }',
              fieldName: 'bagsByIds',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ ids }),
              fields: {
                tag: {
                  selectionSet: '{ id }',
                  computed: true,
                },
              },
            },
          },
        },
      ],
      // Bag and Mid both provide currency so each nested item path binds a
      // distinct nearest ancestor (USD / GBP / EUR) and forks the shared Item.
      contextProviders: { currencyContext: ['Bag', 'Mid'] },
    });

    const document = parse(`{
      bags {
        currency
        tag
        item { label }
        mid {
          currency
          item { label }
        }
        deep {
          mid {
            currency
            item { label }
          }
        }
      }
    }`);
    const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());

    const sharedItem: Record<string, any> = { __typename: 'Item', id: 'i1' };
    const entityHops = collectEntityHops(planTree(plan));
    const labelHop = entityHops.find(
      h => h.kind === 'Fetch' && h.contextArguments?.length,
    ) as Extract<StitchPlanNode, { kind: 'Fetch' }>;
    const bagHop = entityHops.find(
      h =>
        h.kind === 'Fetch' &&
        h.entityTypeName === 'Bag' &&
        !(h as Extract<StitchPlanNode, { kind: 'Fetch' }>).contextArguments?.length,
    ) as Extract<StitchPlanNode, { kind: 'Fetch' }>;
    expect(labelHop).toBeDefined();
    expect(bagHop).toBeDefined();
    sharedItem[OBJECT_SUBSCHEMA_SYMBOL as any] = labelHop.subschema;

    const midGbp: Record<string, any> = {
      __typename: 'Mid',
      currency: 'GBP',
      item: sharedItem,
    };
    const midEur: Record<string, any> = {
      __typename: 'Mid',
      currency: 'EUR',
      item: sharedItem,
    };
    const bag0: Record<string, any> = {
      __typename: 'Bag',
      id: 'b1',
      currency: 'USD',
      item: sharedItem,
      mid: midGbp,
      deep: { __typename: 'Deep', mid: midEur },
    };
    bag0[OBJECT_SUBSCHEMA_SYMBOL as any] = bagHop.subschema;

    const ctx: BackboneExecutionContext = {
      schema,
      document,
      operation: plan.operation,
      fragments: plan.fragments,
      variableValues: {},
      contextValue: {},
      rootValue: undefined,
      data: { bags: [bag0] },
      errors: [],
      entityByRepHash: new Map(),
    };

    const orderedHops = [bagHop, ...entityHops.filter(h => h !== bagHop)];

    const bagBase = bagHop.subschema.executor!;
    bagHop.subschema.executor = (async req => {
      ordinaryStarted = true;
      capturedBag0 = ctx.data.bags[0];
      expect(capturedBag0).toBe(bag0);
      releaseContextual();
      await new Promise<void>(resolve => setTimeout(resolve, 30));
      return bagBase(req);
    }) as typeof bagBase;

    const labelBase = labelHop.subschema.executor!;
    labelHop.subschema.executor = (async req => {
      await contextualGate;
      expect(ordinaryStarted).toBe(true);
      return labelBase(req);
    }) as typeof labelBase;

    const isolatedRoot: StitchPlanNode = {
      kind: 'Parallel',
      nodes: orderedHops.map((hop, i) => ({
        ...hop,
        id: `chain-${i}`,
        dependsOn: [],
        completesIds: [`chain-${i}`],
      })),
    };

    await awaitPlan(executeDataflowPlan(compileStitchPlanProgram(isolatedRoot), ctx));

    expect(ordinaryStarted).toBe(true);
    expect(capturedBag0).toBe(bag0);
    expect(ctx.errors).toEqual([]);
    // Contextual forks under the same Bag must have COW-chained the ancestor.
    expect(ctx.data.bags[0]).not.toBe(bag0);
    expect(ctx.entityForks?.get(bag0)?.length).toBeGreaterThanOrEqual(1);
    const bag1 = ctx.entityForks!.get(bag0)![0]!;
    expect(ctx.entityForks?.get(bag1)?.length).toBeGreaterThanOrEqual(1);
    expect(ctx.data.bags[0]).toBe(ctx.entityForks!.get(bag1)![0]);
    // Live ancestor must receive the delayed ordinary tag.
    expect(ctx.data.bags[0]).toMatchObject({
      currency: 'USD',
      tag: 'tag-b1',
    });
    expect(ctx.data.bags[0].item.label).toBe('label:USD');
    expect(ctx.data.bags[0].mid.item.label).toBe('label:GBP');
    expect(ctx.data.bags[0].deep.mid.item.label).toBe('label:EUR');
  });

  it('pathless contextual executor rejection lands on each selected field response key', async () => {
    const { getBackboneExecutorBySchema } = await import('../../src/backbone/index.js');
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
          label(code: String): String
          note(code: String): String
        }
        type Bag {
          id: ID!
          currency: String
          item: Item
        }
        type Query {
          bags: [Bag]
          itemById(id: ID!): Item
        }
      `,
      resolvers: {
        Query: {
          bags: () => [{ id: 'b1', currency: 'USD', item: { __typename: 'Item', id: 'i1' } }],
          itemById: () => {
            throw new Error('connection reset');
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Item: {
              selectionSet: '{ id }',
              fieldName: 'itemById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'bagContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
                note: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'bagContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { bagContext: ['Bag'] },
    });
    const result = (await getBackboneExecutorBySchema(schema)({
      document: parse(`{
        bags {
          currency
          item {
            tag: label
            note
          }
        }
      }`),
    })) as ExecutionResult;
    const paths = (result.errors ?? []).map(e => e.path);
    // Pathless rejection must name each selected leaf (alias `tag`, natural `note`).
    expect(paths).toContainEqual(['bags', 0, 'item', 'tag']);
    expect(paths).toContainEqual(['bags', 0, 'item', 'note']);
    expect(paths.every(p => p && p[p.length - 1] !== 'item')).toBe(true);
  });

  it('pathless rejection expands onto aliased fields inside inline fragments', async () => {
    // Covering-type coalesce wraps concrete selections in `... on Item { … }`.
    // leafResponseKeysFromSelection must walk those fragments so pathless
    // rejections name the aliased response key, not only the parent entity.
    let releaseReject!: () => void;
    const rejectGate = new Promise<void>(resolve => {
      releaseReject = resolve;
    });

    const bagsSubgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          id: ID!
          label(code: String): String
        }
        type Bag {
          id: ID!
          currency: String
          item: Item
        }
        type Query {
          bags: [Bag]
          itemById(id: ID!): Item
        }
      `,
      resolvers: {
        Query: {
          bags: () => [],
          itemById: () => ({ __typename: 'Item', id: 'i1' }),
        },
        Item: {
          label: () => 'unused',
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: bagsSubgraph,
          executor: createDefaultExecutor(bagsSubgraph),
          merge: {
            Item: {
              selectionSet: '{ id }',
              fieldName: 'itemById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'bagContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { bagContext: ['Bag'] },
    });

    const document = parse(`{
      bags {
        currency
        item { tag: label }
      }
    }`);
    const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());

    const entityHops = collectEntityHops(planTree(plan));
    const labelHop = entityHops.find(
      h => h.kind === 'Fetch' && h.contextArguments?.length,
    ) as Extract<StitchPlanNode, { kind: 'Fetch' }>;
    expect(labelHop).toBeDefined();

    // Simulate coalesce wrapping the aliased contextual field in an inline fragment.
    const wrappedSelection: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: {
            kind: Kind.NAMED_TYPE,
            name: { kind: Kind.NAME, value: 'Item' },
          },
          selectionSet: labelHop.selectionSet,
        },
      ],
    };
    const hop: Extract<StitchPlanNode, { kind: 'Fetch' }> = {
      ...labelHop,
      id: 'frag-leaf',
      dependsOn: [],
      completesIds: ['frag-leaf'],
      selectionSet: wrappedSelection,
    };

    const item: Record<string, any> = { __typename: 'Item', id: 'i1' };
    item[OBJECT_SUBSCHEMA_SYMBOL as any] = hop.subschema;
    const bag: Record<string, any> = {
      __typename: 'Bag',
      id: 'b1',
      currency: 'USD',
      item,
    };

    const base = hop.subschema.executor!;
    hop.subschema.executor = (async () => {
      releaseReject();
      throw new Error('connection reset');
    }) as typeof base;

    const ctx: BackboneExecutionContext = {
      schema,
      document,
      operation: plan.operation,
      fragments: plan.fragments,
      variableValues: {},
      contextValue: {},
      rootValue: undefined,
      data: { bags: [bag] },
      errors: [],
      entityByRepHash: new Map(),
    };

    await awaitPlan(executeDataflowPlan(compileStitchPlanProgram(hop), ctx));
    await rejectGate;

    const paths = ctx.errors.map(e => (e as { path?: ReadonlyArray<string | number> }).path);
    expect(paths).toContainEqual(['bags', 0, 'item', 'tag']);
    expect(paths.every(p => p && p[p.length - 1] !== 'item')).toBe(true);
  });

  it('pathless rejection skips typed-fragment leaves for the wrong runtime type', async () => {
    // Covering Fetch may wrap Book-only and Movie-only fields in sibling
    // `... on Book` / `... on Movie` fragments. A Movie parent must not get
    // Book-only response keys on a pathless rejection.
    let releaseReject!: () => void;
    const rejectGate = new Promise<void>(resolve => {
      releaseReject = resolve;
    });

    const mediaSubgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          bookLabel(code: String): String
        }
        type Movie {
          id: ID!
          movieLabel(code: String): String
        }
        type Shelf {
          id: ID!
          currency: String
          movie: Movie
        }
        type Query {
          shelves: [Shelf]
          movieById(id: ID!): Movie
        }
      `,
      resolvers: {
        Query: {
          shelves: () => [],
          movieById: () => ({ __typename: 'Movie', id: 'm1' }),
        },
        Movie: {
          movieLabel: () => 'unused',
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: mediaSubgraph,
          executor: createDefaultExecutor(mediaSubgraph),
          merge: {
            Movie: {
              selectionSet: '{ id }',
              fieldName: 'movieById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                movieLabel: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'shelfContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { shelfContext: ['Shelf'] },
    });

    const document = parse(`{
      shelves {
        currency
        movie { movieTag: movieLabel }
      }
    }`);
    const plan = buildStitchPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());

    const entityHops = collectEntityHops(planTree(plan));
    const labelHop = entityHops.find(
      h => h.kind === 'Fetch' && h.contextArguments?.length,
    ) as Extract<StitchPlanNode, { kind: 'Fetch' }>;
    expect(labelHop).toBeDefined();

    // Covering-type coalesce: Book + Movie sibling fragments on one selection.
    const coveringSelection: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: {
            kind: Kind.NAMED_TYPE,
            name: { kind: Kind.NAME, value: 'Book' },
          },
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: [
              {
                kind: Kind.FIELD,
                alias: { kind: Kind.NAME, value: 'bookTag' },
                name: { kind: Kind.NAME, value: 'bookLabel' },
              },
            ],
          },
        },
        {
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: {
            kind: Kind.NAMED_TYPE,
            name: { kind: Kind.NAME, value: 'Movie' },
          },
          selectionSet: labelHop.selectionSet,
        },
      ],
    };
    const hop: Extract<StitchPlanNode, { kind: 'Fetch' }> = {
      ...labelHop,
      id: 'mixed-leaf',
      dependsOn: [],
      completesIds: ['mixed-leaf'],
      selectionSet: coveringSelection,
    };

    const movie: Record<string, any> = { __typename: 'Movie', id: 'm1' };
    movie[OBJECT_SUBSCHEMA_SYMBOL as any] = hop.subschema;
    const shelf: Record<string, any> = {
      __typename: 'Shelf',
      id: 's1',
      currency: 'USD',
      movie,
    };

    const base = hop.subschema.executor!;
    hop.subschema.executor = (async () => {
      releaseReject();
      throw new Error('connection reset');
    }) as typeof base;

    const ctx: BackboneExecutionContext = {
      schema,
      document,
      operation: plan.operation,
      fragments: plan.fragments,
      variableValues: {},
      contextValue: {},
      rootValue: undefined,
      data: { shelves: [shelf] },
      errors: [],
      entityByRepHash: new Map(),
    };

    await awaitPlan(executeDataflowPlan(compileStitchPlanProgram(hop), ctx));
    await rejectGate;

    const paths = ctx.errors.map(e => (e as { path?: ReadonlyArray<string | number> }).path);
    expect(paths).toContainEqual(['shelves', 0, 'movie', 'movieTag']);
    expect(paths.some(p => p && p[p.length - 1] === 'bookTag')).toBe(false);
  });
});
