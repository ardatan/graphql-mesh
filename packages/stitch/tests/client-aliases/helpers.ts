import { Kind, parse, type GraphQLSchema, type OperationDefinitionNode } from 'graphql';
import { buildQueryPlan } from '../../src/backbone/index.js';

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
