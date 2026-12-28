import { OperationTypeNode, type GraphQLSchema, type OperationDefinitionNode } from 'graphql';
import type { QueryPlan } from '../../types.js';
import { collectPlannedFields } from './coverage.js';
import { createOperationDocument, splitMutationRootFields, type Fragments } from './document.js';
import { executedResponseKeys } from './executed.js';
import { collectMissingFields, nestedPathKey } from './missing.js';
import { moveMissingFields } from './move.js';

/** The missing fields of `plan`, named as in `operation`. */
function findMissingFields(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Fragments,
  plan: QueryPlan,
): Map<string, Set<string>> {
  const executed = executedResponseKeys(operation, fragments, plan);
  const missing = collectMissingFields(
    schema,
    plan.operation,
    plan.fragments,
    collectPlannedFields(plan.plan, plan.fragments),
  );
  if (!executed.size) {
    return missing;
  }
  const clientKey = (key: string) => executed.get(key) ?? key;
  return new Map(
    [...missing].map(([path, responseKeys]) => [
      nestedPathKey((JSON.parse(path) as string[]).map(clientKey)),
      new Set([...responseKeys].map(clientKey)),
    ]),
  );
}

/**
 * A plan loads the fields of a `Query` below another field only when the same
 * subgraph request already returns them. This moves every other field of that
 * `Query` to a root operation of its own, which is planned like any request.
 */
export function splitNestedRoots(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Fragments,
  plan: QueryPlan,
  buildPlan: (operation: OperationDefinitionNode, fragments: Fragments) => QueryPlan,
): QueryPlan {
  const missing = findMissingFields(schema, operation, fragments, plan);
  if (!missing.size) {
    return plan;
  }
  if (operation.operation === OperationTypeNode.MUTATION) {
    const serialOperations = splitMutationRootFields(operation, fragments);
    if (serialOperations != null) {
      return { ...plan, incomplete: false, serialOperations };
    }
  }
  for (;;) {
    const { selections, drafts } = moveMissingFields(schema, operation, fragments, missing);
    const main = createOperationDocument(operation, operation.operation, selections, fragments);
    const mainPlan = buildPlan(main.operation, main.fragments);
    // The plan without the moved fields can leave out a field that the first plan loaded.
    const remaining = findMissingFields(schema, main.operation, main.fragments, mainPlan);
    let added = false;
    for (const [key, responseKeys] of remaining) {
      const known = missing.get(key) ?? new Set<string>();
      for (const responseKey of responseKeys) {
        if (!known.has(responseKey)) {
          known.add(responseKey);
          added = true;
        }
      }
      missing.set(key, known);
    }
    if (added) {
      continue;
    }
    if (!drafts.length) {
      return plan;
    }
    return {
      ...mainPlan,
      // The request extensions describe the client document, not this one.
      passthrough: undefined,
      nestedRoots: {
        document: main.document,
        operations: drafts.map(({ selections: moved, order, ...draft }) => ({
          ...draft,
          order: [...order],
          document: createOperationDocument(operation, OperationTypeNode.QUERY, moved, fragments)
            .document,
        })),
      },
    };
  }
}
