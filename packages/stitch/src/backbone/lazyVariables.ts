import { GraphQLError, type VariableDefinitionNode } from 'graphql';
import type { QueryPlanVariableCoercers } from './plan/variableCoercers.js';

const LAZY_VARIABLES = Symbol('stitch.lazyVariableValues');

type LazyVariableState = {
  coercers: QueryPlanVariableCoercers;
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

function wireHasOwn(wire: Record<string, any> | undefined, name: string): boolean {
  return wire != null && Object.prototype.hasOwnProperty.call(wire, name);
}

/**
 * Coerce one variable the first time it is read. Later reads use the cached
 * coerced value. Plan-time compiled coercers own default / non-null / parse.
 */
export function coerceLazyVariableValue(
  variableValues: Record<string, any> | undefined,
  name: string,
): void {
  const state = stateOf(variableValues);
  if (state == null || state.done.has(name)) {
    return;
  }
  const coercer = state.coercers.get(name);
  if (coercer == null) {
    return;
  }
  state.done.add(name);

  const supplied = wireHasOwn(state.wire, name);
  const wireValue = supplied ? state.wire![name] : undefined;
  // Yoga may leave an own key with value undefined; treat that as omitted.
  const result = coercer.coerce(wireValue === undefined ? undefined : wireValue);
  if (result.ok === false) {
    state.errors.push(result.error);
    return;
  }
  if (result.value !== undefined) {
    Object.defineProperty(state.target, name, {
      value: result.value,
      writable: true,
      enumerable: true,
      configurable: true,
    });
  }
}

/**
 * Lazy coerced bag for the direct executor path. Each variable runs its
 * plan-compiled coercer once on first access. Unused names are not coerced.
 */
export function createLazyVariableValues(
  coercers: QueryPlanVariableCoercers,
  variableDefinitions: readonly VariableDefinitionNode[],
  wire: Record<string, any> | undefined,
): Record<string, any> {
  const target: Record<string, any> = {};
  const defs = new Map<string, VariableDefinitionNode>();
  for (const def of variableDefinitions) {
    defs.set(def.variable.name.value, def);
  }
  const state: LazyVariableState = {
    coercers,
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
