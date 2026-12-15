import { versionInfo, type GraphQLSchema, type VariableDefinitionNode } from 'graphql';
import type { QueryPlanVariableCoercers } from './backbone/plan/variableCoercers.js';

function emptySources(): Record<string, unknown> {
  return Object.create(null);
}

/**
 * Build GraphQL 17 `sources` from plan-compiled coercers + the execute bag.
 * `replaceVariables` needs `signature.type` (the GraphQL input type object) to
 * turn coerced values back into AST literals inside input / custom-scalar args.
 * No runtime `getVariableValues`.
 */
function sourcesFromPlanCoercers(
  coercers: QueryPlanVariableCoercers | undefined,
  coerced: Record<string, any>,
): Record<string, unknown> {
  const sources = emptySources();
  if (coercers == null) {
    return sources;
  }
  for (const [name, coercer] of coercers) {
    const signature: {
      name: string;
      type: (typeof coercer)['type'];
      default?: { literal: NonNullable<(typeof coercer)['def']['defaultValue']> };
    } = {
      name: coercer.name,
      type: coercer.type,
    };
    if (coercer.def.defaultValue != null) {
      signature.default = { literal: coercer.def.defaultValue };
    }
    sources[name] = {
      signature,
      value: Object.prototype.hasOwnProperty.call(coerced, name) ? coerced[name] : undefined,
    };
  }
  return sources;
}

/**
 * Shape the execute variable bag for subscription `getArgumentValues` / info.
 * GraphQL 16: the flat coerced map. GraphQL 17: `{ coerced, sources }`.
 *
 * Does not coerce. Callers must materialize values first through the plan
 * compiled lazy bag (`ensureUsedVariableValues`). Request-supplied `sources`
 * are reused when present; otherwise sources are built from plan coercers.
 */
export function variableValuesForSubscription(
  _schema: GraphQLSchema,
  variableDefinitions: readonly VariableDefinitionNode[] | undefined,
  flatCoercedValues: Record<string, any>,
  options: {
    wireValues?: Record<string, any>;
    sources?: Record<string, unknown>;
    variableCoercers?: QueryPlanVariableCoercers;
    major?: number;
  } = {},
): any {
  if ((options.major ?? versionInfo.major) < 17) {
    return flatCoercedValues;
  }
  // Null prototype: a variable named `__proto__` is a regular own key.
  const coerced: Record<string, any> = Object.create(null);
  // Prefer operation defs so lazy bags materialize used names (Object.keys on
  // a lazy proxy only lists already-cached target keys).
  if (variableDefinitions?.length) {
    for (const def of variableDefinitions) {
      const name = def.variable.name.value;
      if (
        Object.prototype.hasOwnProperty.call(flatCoercedValues, name) &&
        flatCoercedValues[name] !== undefined
      ) {
        coerced[name] = flatCoercedValues[name];
      }
    }
  }
  for (const name of Object.keys(flatCoercedValues)) {
    if (flatCoercedValues[name] !== undefined) {
      coerced[name] = flatCoercedValues[name];
    }
  }
  const sources =
    options.sources != null
      ? options.sources
      : sourcesFromPlanCoercers(options.variableCoercers, coerced);
  return { coerced, sources };
}
