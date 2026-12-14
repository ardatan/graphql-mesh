import { parse } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionResult } from '@graphql-tools/utils';
import {
  buildQueryPlan,
  getBackboneExecutorBySchema,
  type QueryPlanBuildNode,
} from '../../../../../src/backbone/index';
import { stitchSchemas } from '../../../../../src/stitchSchemas';

export async function exec(
  executor: ReturnType<typeof getBackboneExecutorBySchema>,
  request: Parameters<typeof executor>[0],
): Promise<ExecutionResult> {
  return (await executor(request)) as ExecutionResult;
}

export function findResolveToNode(
  node: QueryPlanBuildNode | undefined,
  responseKey: string,
  parentTypeName?: string,
): QueryPlanBuildNode | null {
  if (!node) return null;
  if (node.kind === 'FetchNode' && node.resolveToWrite?.responseKey === responseKey) {
    if (!parentTypeName || node.parentTypeName === parentTypeName) {
      return node;
    }
  }
  if (node.kind === 'BatchFetchNode' && node.resolveToBatch?.responseKey === responseKey) {
    if (!parentTypeName || node.resolveToBatch.parentTypeName === parentTypeName) {
      return node;
    }
  }
  if ('continue' in node && node.continue) {
    const found = findResolveToNode(node.continue, responseKey, parentTypeName);
    if (found) return found;
  }
  if ('nodes' in node) {
    for (const child of node.nodes) {
      const found = findResolveToNode(child, responseKey, parentTypeName);
      if (found) return found;
    }
  }
  if (node.kind === 'ConditionNode') {
    return (
      findResolveToNode(node.ifClause, responseKey, parentTypeName) ??
      findResolveToNode(node.elseClause, responseKey, parentTypeName)
    );
  }
  return null;
}

export function makeTargetSchema(resolveToDirective: Record<string, unknown>, extraFieldArgs = '') {
  const source = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      scalar JSON
      type Item {
        key: String
      }
      input FilterInput {
        id: String
        ids: [String!]
        days: Int
        active: Boolean
        cursor: String
        tags: [String!]
      }
      type Query {
        complexData(
          id: String
          ids: [String!]
          days: Int
          active: Boolean
          cursor: String
          tags: [String!]
          counts: [Int!]
          flags: [Boolean!]
          input: FilterInput
          filters: [FilterInput!]
          payload: JSON
        ): Item
        batchData(ids: [String!], filters: [FilterInput!], active: Boolean, limit: Int): [Item]
      }
    `,
    resolvers: {
      Query: {
        complexData: (_: unknown, args: Record<string, any>) => ({
          key: JSON.stringify(args),
        }),
        batchData: (_: unknown, args: Record<string, any>) => {
          const ids: string[] = args.ids ?? args.filters?.[0]?.ids ?? [];
          return ids.map(id => ({
            key: JSON.stringify({
              id,
              active: args.active,
              limit: args.limit,
              filters: args.filters,
            }),
          }));
        },
      },
    },
  });

  const parentSubgraph = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Target {
        id: String!
        tag: String
        authorId: String
      }
      type Query {
        targets: [Target]
      }
    `,
    resolvers: {
      Query: {
        targets: () => [{ id: 't1', tag: 'news', authorId: 'a1' }],
      },
    },
  });

  const schema = stitchSchemas({
    subschemas: [
      {
        name: 'Parent',
        schema: parentSubgraph,
        executor: createDefaultExecutor(parentSubgraph),
      },
      {
        name: 'Subgraph1',
        schema: source,
        executor: createDefaultExecutor(source),
      },
    ],
    typeDefs: /* GraphQL */ `
      input GatewayFilter {
        id: String
        ids: [String!]
      }
      extend type Target {
        complexDataItem${extraFieldArgs}: Item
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
      resolveTo: [resolveToDirective],
    },
  };
  return schema;
}
