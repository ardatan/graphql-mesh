import { parse } from 'graphql';
import { createDefaultExecutor, OBJECT_SUBSCHEMA_SYMBOL } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionResult } from '@graphql-tools/utils';
import { executeDataflowPlan } from '../../src/backbone/executeStitchPlan.js';
import { buildStitchPlan } from '../../src/backbone/index.js';
import type { BackboneExecutionContext, StitchPlanNode } from '../../src/backbone/types.js';
import { stitchSchemas } from '../../src/stitchSchemas.js';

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
      expect(plan.incompleteReasons).toEqual([]);

      // Two response positions share one Item object in ctx.data (real fork).
      const sharedItem: Record<string, any> = { __typename: 'Item', id: 'i1' };
      const bagsSubschema = (plan.root as any).subschema
        ? (plan.root as any).subschema
        : collectEntityHops(plan.root)[0]!.subschema;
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
        infoStub: {},
        entityByRepHash: new Map(),
      };
      expect(ctx.data.bags[0].item).toBe(ctx.data.bags[1].item);

      const entityHops = collectEntityHops(plan.root);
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

      await awaitPlan(executeDataflowPlan(isolatedRoot, ctx));

      expect(ctx.errors).toEqual([]);
      // Fork must have split the shared identity.
      expect(ctx.data.bags[0].item).not.toBe(ctx.data.bags[1].item);
      expect(ctx.data.bags[0].item.label).toBe('label:USD');
      expect(ctx.data.bags[1].item.label).toBe('label:GBP');
    },
  );

  it('delayed ordinary Fetch still reaches forked shared parents', async () => {
    let releaseOrdinary!: () => void;
    const ordinaryGate = new Promise<void>(resolve => {
      releaseOrdinary = resolve;
    });
    let contextualStarted = 0;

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
          itemById: (_: unknown, { id }: { id: string }) => {
            contextualStarted++;
            if (contextualStarted >= 1) {
              queueMicrotask(() => releaseOrdinary());
            }
            return { __typename: 'Item', id };
          },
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
          itemsByIds: async (_: unknown, { ids }: { ids: string[] }) => {
            await ordinaryGate;
            return ids.map(id => ({ __typename: 'Item', id, title: 'shared-title' }));
          },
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
    expect(plan.incompleteReasons).toEqual([]);

    const sharedItem: Record<string, any> = { __typename: 'Item', id: 'i1' };
    const entityHops = collectEntityHops(plan.root);
    const labelHop = entityHops.find(
      h => h.kind === 'Fetch' && h.contextArguments?.length,
    ) as Extract<StitchPlanNode, { kind: 'Fetch' }>;
    expect(labelHop).toBeDefined();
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
      infoStub: {},
      entityByRepHash: new Map(),
    };
    expect(ctx.data.bags[0].item).toBe(ctx.data.bags[1].item);

    const isolatedRoot: StitchPlanNode = {
      kind: 'Parallel',
      nodes: entityHops.map((hop, i) => ({
        ...hop,
        id: `fork-${i}`,
        dependsOn: [],
        completesIds: [`fork-${i}`],
      })),
    };

    await awaitPlan(executeDataflowPlan(isolatedRoot, ctx));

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
});
