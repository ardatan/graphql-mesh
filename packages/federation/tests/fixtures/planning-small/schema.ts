import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { parse, type GraphQLSchema } from 'graphql';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import type { Executor } from '@graphql-tools/utils';
import { getStitchedSchemaFromSupergraphSdl } from '../../../src/supergraph';
import { composeLocalSchemasWithApollo } from '../../helpers/composeLocalSchemasWithApollo';
import { schema as inventorySchema } from '../gateway/services/inventory/server';
import { schema as productsSchema } from '../gateway/services/products/server';
import { schema as reviewsSchema } from '../gateway/services/reviews/server';
import {
  bestTrace,
  sequentialDepth,
  type PlanTrace,
  type TracedFetch,
} from '../planning-large/mockServer';

const users = [
  { id: '1', name: 'Ada Lovelace', username: '@ada', birthday: '1815-12-10' },
  { id: '2', name: 'Alan Turing', username: '@complete', birthday: '1912-06-23' },
];

function accountsSchema(): GraphQLSchema {
  const typeDefs = parse(
    readFileSync(join(__dirname, '../gateway/services/accounts/typeDefs.graphql'), 'utf8') +
      '\nextend type User { birthday: String }\n',
  );
  return buildSubgraphSchema([
    {
      typeDefs,
      resolvers: {
        User: {
          __resolveReference(object: { id: string }) {
            return users.find(user => user.id === object.id) ?? { ...object, ...users[0] };
          },
          birthday(user: { id: string; birthday?: string }) {
            return user.birthday ?? users.find(item => item.id === user.id)?.birthday ?? null;
          },
        },
        Query: {
          me: () => users[0],
          users: () => users,
          user: (_: unknown, args: { id: string }) => users.find(user => user.id === args.id),
        },
      },
    },
  ]);
}

export type SmallPlanningSchema = {
  supergraphSdl: string;
  schema: GraphQLSchema;
  startTrace: (delayMs?: number) => void;
  stopTrace: () => TracedFetch[];
};

export async function createSmallPlanningSchema(): Promise<SmallPlanningSchema> {
  const subgraphs = {
    accounts: accountsSchema(),
    products: productsSchema,
    reviews: reviewsSchema,
    inventory: inventorySchema,
  };
  const supergraphSdl = await composeLocalSchemasWithApollo(
    Object.entries(subgraphs).map(([name, schema]) => ({ name, schema })),
  );
  let tracing = false;
  let delayMs = 0;
  let recorded: TracedFetch[] = [];
  const executors = new Map<string, Executor>();
  for (const [name, schema] of Object.entries(subgraphs)) {
    const base = createDefaultExecutor(schema);
    executors.set(name, async request => {
      const start = Date.now();
      if (delayMs > 0) {
        await new Promise(resolve => setTimeout(resolve, delayMs));
      }
      try {
        return await base(request);
      } finally {
        if (tracing) {
          recorded.push({ start, end: Date.now(), subgraph: name });
        }
      }
    });
  }
  const schema = getStitchedSchemaFromSupergraphSdl({
    supergraphSdl,
    onSubschemaConfig(config) {
      const executor = executors.get(config.name.toLowerCase());
      if (executor) {
        config.executor = executor;
      }
    },
  });
  return {
    supergraphSdl,
    schema,
    startTrace(nextDelayMs = 50) {
      delayMs = nextDelayMs;
      recorded = [];
      tracing = true;
    },
    stopTrace() {
      tracing = false;
      delayMs = 0;
      return recorded;
    },
  };
}

export function traceSmallFetches(fetches: readonly TracedFetch[]): PlanTrace {
  return {
    fetches: fetches.length,
    subgraphs: new Set(fetches.map(fetch => fetch.subgraph)).size,
    depth: sequentialDepth(fetches),
  };
}

export { bestTrace };
