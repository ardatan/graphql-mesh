import { Kind, parse, type GraphQLSchema, type OperationDefinitionNode } from 'graphql';
import { buildQueryPlan, getBackboneExecutorBySchema } from '../../src/backbone/index.js';
import { setStitchPublishResult } from '../../src/backbone/pubsub/publish/plan.js';
import type { stitchSchemas } from '../../src/stitchSchemas.js';

export const idHintTypeDefs = /* GraphQL */ `
  extend type Item {
    idHint: String
  }
`;

export const idHintResolvers = {
  Item: {
    idHint: {
      selectionSet: '{ id }',
      resolve: () => 'hint',
    },
  },
};

export const detailIdHintTypeDefs = /* GraphQL */ `
  extend type Detail {
    idHint: String
  }
`;

export const detailIdHintResolvers = {
  Detail: {
    idHint: {
      selectionSet: '{ id }',
      resolve: () => 'hint',
    },
  },
};

/** Isolation ran when the planner stored the internal name for the client `id`. */
export function expectIsolatedId(schema: GraphQLSchema, query: string): void {
  const document = parse(query);
  const operation = document.definitions.find(
    (definition): definition is OperationDefinitionNode =>
      definition.kind === Kind.OPERATION_DEFINITION,
  );
  const fragments = Object.fromEntries(
    document.definitions
      .filter(definition => definition.kind === Kind.FRAGMENT_DEFINITION)
      .map(definition => [definition.name.value, definition]),
  );
  const plan = buildQueryPlan(schema, operation!, fragments);
  expect(plan.clientResponseKeys?.get('__stitch_alias_id')).toBe('id');
}

export async function publishRaw(
  schema: ReturnType<typeof stitchSchemas>,
  query: string,
): Promise<{ result: unknown; raw: Record<string, unknown> | undefined }> {
  let raw: Record<string, unknown> | undefined;
  const context = {};
  setStitchPublishResult(context, args => {
    raw = args.rawData;
  });
  const result = await getBackboneExecutorBySchema(schema)({
    document: parse(query),
    context,
  });
  return { result, raw };
}
