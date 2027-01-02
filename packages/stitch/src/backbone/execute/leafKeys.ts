import { isObjectType, isTypeSubTypeOf, type GraphQLSchema } from 'graphql';
import { evaluateRunIf } from '../runIf.js';
import type { BackboneExecutionContext, StitchLeafKeyNode } from '../types.js';

export function fragmentApplies(
  schema: GraphQLSchema | undefined,
  runtimeTypeName: string | undefined,
  typeConditionName: string | undefined,
): boolean {
  if (typeConditionName == null || runtimeTypeName == null) {
    return true;
  }
  if (runtimeTypeName === typeConditionName) {
    return true;
  }
  const runtime = schema?.getType(runtimeTypeName);
  const condition = schema?.getType(typeConditionName);
  return (
    schema != null &&
    runtime != null &&
    condition != null &&
    isObjectType(runtime) &&
    isTypeSubTypeOf(schema, runtime, condition)
  );
}

/**
 * Read plan-time leaf keys for the concrete type name. With `ctx`, keys that the variables of
 * the request leave out are skipped.
 */
export function leafKeysFromSelection(
  execution: readonly StitchLeafKeyNode[] | undefined,
  schema?: GraphQLSchema,
  runtimeTypeName?: string,
  ctx?: BackboneExecutionContext,
): string[] {
  if (execution == null) {
    return [];
  }
  const keys: string[] = [];
  const walk = (nodes: readonly StitchLeafKeyNode[]): void => {
    for (const node of nodes) {
      if (
        node.gate != null &&
        ctx != null &&
        !evaluateRunIf(node.gate, ctx.variableValues, ctx.variableCoercers)
      ) {
        continue;
      }
      if (node.key != null) {
        keys.push(node.key);
        continue;
      }
      if (!fragmentApplies(schema, runtimeTypeName, node.typeCondition)) {
        continue;
      }
      if (node.children) {
        walk(node.children);
      }
    }
  };
  walk(execution);
  return keys;
}
