import {
  getVariableValues,
  versionInfo,
  type GraphQLSchema,
  type VariableDefinitionNode,
} from 'graphql';
import { coerceGetVariableValuesResult } from '@graphql-tools/utils';
import { isLazyVariableValues } from './backbone/lazyVariables.js';

function emptySources(): Record<string, unknown> {
  return Object.create(null);
}

/**
 * `info.variableValues` / `getArgumentValues` input for a subscription node.
 * GraphQL 16: the flat coerced map. GraphQL 17: the `{ coerced, sources }`
 * envelope. `sources` (signatures + supplied values) come from the request's
 * own variable coercion when known; otherwise from a fresh coercion of the
 * wire variables, which also fills operation defaults. Either way variables
 * nested in literals (`filter: { topic: $topic }`) are substituted and
 * defaults apply when a variable is omitted. Values already coerced by the
 * request win. `major` is injectable for tests.
 *
 * For GraphQL 16/17 `getArgumentValues` variable shaping, use
 * `asGetArgumentValuesVariables` from `@graphql-tools/utils`.
 */
function wireSuppliedMissingFromFlat(
  variableDefinitions: readonly VariableDefinitionNode[] | undefined,
  flatCoercedValues: Record<string, any>,
  wireValues: Record<string, any> | undefined,
): boolean {
  if (variableDefinitions == null || variableDefinitions.length === 0 || wireValues == null) {
    return false;
  }
  // Lazy bags already coerce from wire on read — probing them would force a
  // duplicate coerce before getVariableValues fills the GQL17 envelope.
  if (isLazyVariableValues(flatCoercedValues)) {
    return false;
  }
  for (const def of variableDefinitions) {
    const name = def.variable.name.value;
    if (!Object.prototype.hasOwnProperty.call(wireValues, name) || wireValues[name] === undefined) {
      continue;
    }
    if (
      !Object.prototype.hasOwnProperty.call(flatCoercedValues, name) ||
      flatCoercedValues[name] === undefined
    ) {
      return true;
    }
  }
  return false;
}

function coerceVariablesFromWire(
  schema: GraphQLSchema,
  variableDefinitions: readonly VariableDefinitionNode[],
  wireValues: Record<string, any>,
): { coerced: Record<string, any>; sources: Record<string, unknown> } | undefined {
  const normalized = coerceGetVariableValuesResult(
    getVariableValues(schema, variableDefinitions, wireValues, { maxErrors: 50 }),
  );
  if ('errors' in normalized) {
    return undefined;
  }
  return normalized.variableValues;
}

export function variableValuesForSubscription(
  schema: GraphQLSchema,
  variableDefinitions: readonly VariableDefinitionNode[] | undefined,
  flatCoercedValues: Record<string, any>,
  options: {
    wireValues?: Record<string, any>;
    sources?: Record<string, unknown>;
    major?: number;
  } = {},
): any {
  const major = options.major ?? versionInfo.major;
  // Dual-bag execute can leave wire full while the coerced bag is empty
  // (empty upstream info.variableValues + request.variables). Rebuild from
  // wire so getArgumentValues / pubsubTopic `{args.*}` still resolve.
  const refillFromWire = wireSuppliedMissingFromFlat(
    variableDefinitions,
    flatCoercedValues,
    options.wireValues,
  );

  if (major < 17) {
    if (
      !refillFromWire ||
      variableDefinitions == null ||
      variableDefinitions.length === 0 ||
      options.wireValues == null
    ) {
      return flatCoercedValues;
    }
    const fromWire = coerceVariablesFromWire(schema, variableDefinitions, options.wireValues);
    if (fromWire == null) {
      return flatCoercedValues;
    }
    const out: Record<string, any> = Object.create(null);
    Object.assign(out, fromWire.coerced);
    for (const name of Object.keys(flatCoercedValues)) {
      if (flatCoercedValues[name] !== undefined) {
        out[name] = flatCoercedValues[name];
      }
    }
    return out;
  }

  let sources = options.sources;
  // Null prototype: a variable named `__proto__` is a regular own key.
  const coerced: Record<string, any> = Object.create(null);
  if (sources == null || refillFromWire) {
    if (sources == null) {
      sources = emptySources();
    }
    if (variableDefinitions?.length) {
      const fromWire = coerceVariablesFromWire(
        schema,
        variableDefinitions,
        options.wireValues ?? flatCoercedValues,
      );
      if (fromWire != null) {
        sources = fromWire.sources;
        Object.assign(coerced, fromWire.coerced);
      }
    }
  }
  for (const name of Object.keys(flatCoercedValues)) {
    if (flatCoercedValues[name] !== undefined) {
      coerced[name] = flatCoercedValues[name];
    }
  }
  return { coerced, sources };
}
