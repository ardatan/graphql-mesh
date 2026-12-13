import {
  getVariableValues as coerceVariableValues,
  GraphQLError,
  isInputType,
  isNonNullType,
  typeFromAST,
  valueFromAST,
  type GraphQLSchema,
  type VariableDefinitionNode,
} from 'graphql';
import { coerceGetVariableValuesResult } from '@graphql-tools/utils';

/**
 * Lazy per-variable coerce for the direct executor path.
 * Plan-time compiled coercers will drive the leaf walk; this cache still
 * ensures each variable is coerced once on first read.
 */
const LAZY_VARIABLES = Symbol('stitch.lazyVariableValues');

type LazyVariableState = {
  schema: GraphQLSchema;
  defs: Map<string, VariableDefinitionNode>;
  wire: Record<string, any> | undefined;
  done: Set<string>;
  errors: GraphQLError[];
  target: Record<string, any>;
};

function stateOf(variableValues: Record<string, any> | undefined): LazyVariableState | undefined {
  if (variableValues == null) {
    return undefined;
  }
  return (variableValues as any)[LAZY_VARIABLES] as LazyVariableState | undefined;
}

export function isLazyVariableValues(variableValues: Record<string, any> | undefined): boolean {
  return stateOf(variableValues) != null;
}

export function lazyVariableErrors(
  variableValues: Record<string, any> | undefined,
): GraphQLError[] | undefined {
  const state = stateOf(variableValues);
  if (state == null || state.errors.length === 0) {
    return undefined;
  }
  return state.errors;
}

/**
 * Coerce one variable the first time it is read. Later reads use the cached
 * coerced value. A missing wire map is checked before graphql-js reads it.
 */
export function coerceLazyVariableValue(
  variableValues: Record<string, any> | undefined,
  name: string,
): void {
  const state = stateOf(variableValues);
  if (state == null || state.done.has(name)) {
    return;
  }
  const def = state.defs.get(name);
  if (def == null) {
    return;
  }
  state.done.add(name);

  if (state.wire == null) {
    if (def.defaultValue != null) {
      const type = typeFromAST(state.schema, def.type);
      if (type != null && isInputType(type)) {
        try {
          Object.defineProperty(state.target, name, {
            value: valueFromAST(def.defaultValue, type),
            writable: true,
            enumerable: true,
            configurable: true,
          });
        } catch (error) {
          state.errors.push(error as GraphQLError);
        }
      }
      return;
    }
    const type = typeFromAST(state.schema, def.type);
    if (type != null && isNonNullType(type)) {
      state.errors.push(
        new GraphQLError(
          `Variable "$${name}" of required type "${String(type)}" was not provided.`,
          {
            nodes: def,
          },
        ),
      );
    }
    return;
  }

  const coercedResult = coerceVariableValues(state.schema, [def], state.wire, { maxErrors: 50 });
  const normalized = coerceGetVariableValuesResult(coercedResult);
  if ('errors' in normalized) {
    state.errors.push(...normalized.errors);
    return;
  }
  const coerced = normalized.variableValues.coerced;
  if (Object.prototype.hasOwnProperty.call(coerced, name)) {
    Object.defineProperty(state.target, name, {
      value: coerced[name],
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
}

export function createLazyVariableValues(
  schema: GraphQLSchema,
  variableDefinitions: readonly VariableDefinitionNode[],
  wire: Record<string, any> | undefined,
): Record<string, any> {
  const target: Record<string, any> = {};
  const defs = new Map<string, VariableDefinitionNode>();
  for (const def of variableDefinitions) {
    defs.set(def.variable.name.value, def);
  }
  const state: LazyVariableState = {
    schema,
    defs,
    wire,
    done: new Set(),
    errors: [],
    target,
  };
  Object.defineProperty(target, LAZY_VARIABLES, {
    value: state,
    enumerable: false,
  });
  return new Proxy(target, {
    get(obj, prop, receiver) {
      if (typeof prop === 'string') {
        coerceLazyVariableValue(obj, prop);
      }
      return Reflect.get(obj, prop, receiver);
    },
    getOwnPropertyDescriptor(obj, prop) {
      if (typeof prop === 'string') {
        coerceLazyVariableValue(obj, prop);
      }
      return Reflect.getOwnPropertyDescriptor(obj, prop);
    },
    has(obj, prop) {
      if (typeof prop === 'string') {
        coerceLazyVariableValue(obj, prop);
      }
      return Reflect.has(obj, prop);
    },
  });
}
