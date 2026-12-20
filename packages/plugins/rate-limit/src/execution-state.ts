import {
  getNamedType,
  isInterfaceType,
  isObjectType,
  type GraphQLAbstractType,
  type GraphQLError,
  type GraphQLField,
  type GraphQLFieldResolver,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
  type GraphQLTypeResolver,
} from 'graphql';
import type { RateLimitChargeReceipt } from './bucket-types.js';

export type ContextOnlyState = {
  admitted: Set<string>;
  denied: Map<string, GraphQLError>;
  inflight: Map<string, Promise<GraphQLError | undefined>>;
  // Response paths of objects selected through an interface. GraphQL.js
  // resolves nested fields with the runtime object parentType, so the
  // wrapper cannot rely on info.parentType to see the interface selection.
  // Preflight stores candidate return interfaces on the index-stripped path.
  // The executed field then records the interface that actually ran on the
  // path that keeps list indices, so sibling list items cannot overwrite
  // each other.
  returnedInterfaceTypes: Map<string, Map<string, GraphQLInterfaceType>>;
  executedReturnedInterfaceTypes: Map<string, Map<string, GraphQLInterfaceType>>;
  // Runtime object type at each executed response path. Fragment matching
  // uses this so an inactive occurrence cannot lend its interface condition
  // to a field that ran through a different selection.
  executedRuntimeTypes: Map<string, GraphQLObjectType>;
  // Reuse one fragment walk for nested fields that share a response ancestry
  // and runtime type. List items otherwise repeat the same document walk.
  interfaceConditionCache: Map<string, GraphQLInterfaceType[]>;
  // Execution fallbacks. Unconfigured fields must keep the caller's
  // fieldResolver, and abstract values must reuse one type decision per
  // field occurrence. resolveType can return different types for the same
  // object on different paths.
  fieldResolver?: GraphQLFieldResolver<unknown, unknown>;
  typeResolver?: GraphQLTypeResolver<unknown, unknown>;
  resolvedTypes: Map<string, unknown>;
  // Each abstract list occurrence is a distinct proxy. The executor calls
  // resolveType with the list field path and no item index, so the proxy
  // identity is what keeps two occurrences of the same object apart.
  occurrenceTargets: WeakMap<object, object>;
  // Shared context-only charges. One list item must not refund a charge that
  // another item in the same execution still needs.
  shareUses: Map<string, { inflight: number; successes: number; receipt?: unknown }>;
  // Charges written by this invocation. A crashed worker leaves the pending
  // record behind so a later request can refund the abandoned debit.
  pendingReceipts: RateLimitChargeReceipt[];
};

export type RateLimitExecutionScope = {
  // Schema resolveType wrappers key by the executor info path. Recording must
  // call the original resolver and key by the list-item occurrence instead.
  originalResolveTypes: WeakMap<GraphQLAbstractType, GraphQLTypeResolver<unknown, unknown>>;
};

// Per-request state lives on the execution context. A symbol keeps it off the
// enumerable context that identifiers and user resolvers read. Each limiter
// instance uses its own key so two plugins do not share one admission.
export function createRateLimitStateKey(): symbol {
  return Symbol('graphql-mesh.rate-limit.state');
}

const originalContexts = new WeakMap<object, object>();

export function createRateLimitExecutionScope(): RateLimitExecutionScope {
  return {
    originalResolveTypes: new WeakMap(),
  };
}

/**
 * Give this execute its own context object. Resolvers still read the caller's
 * context fields, and two overlapping executes can share one caller context
 * without sharing rate-limit state.
 */
export function bindRateLimitContext(
  contextValue: unknown,
  state: ContextOnlyState,
  stateKey: symbol,
): object {
  const source =
    contextValue != null && (typeof contextValue === 'object' || typeof contextValue === 'function')
      ? (contextValue as object)
      : Object.create(null);
  // Getters and methods that touch private fields must run on the application
  // object. The proxy is only the lookup surface for this execute's state.
  const original = originalContexts.get(source) ?? source;
  const proxy = new Proxy(source, {
    get(_obj, prop) {
      if (prop === stateKey) {
        return state;
      }
      const value = Reflect.get(source, prop, original);
      if (typeof value === 'function') {
        return (...args: unknown[]) =>
          (value as (...inner: unknown[]) => unknown).apply(original, args);
      }
      return value;
    },
    set(_obj, prop, value) {
      return Reflect.set(original, prop, value, original);
    },
    has(_obj, prop) {
      return prop === stateKey || Reflect.has(source, prop);
    },
    deleteProperty(_obj, prop) {
      return Reflect.deleteProperty(original, prop);
    },
    ownKeys() {
      return Reflect.ownKeys(source);
    },
    getOwnPropertyDescriptor(_obj, prop) {
      return Reflect.getOwnPropertyDescriptor(source, prop);
    },
    defineProperty(_obj, prop, descriptor) {
      return Reflect.defineProperty(original, prop, descriptor);
    },
    getPrototypeOf() {
      return Reflect.getPrototypeOf(original);
    },
  });
  originalContexts.set(proxy, original);
  return proxy;
}

export function rateLimitStateFromContext(
  context: unknown,
  stateKey: symbol,
): ContextOnlyState | undefined {
  if (context == null || (typeof context !== 'object' && typeof context !== 'function')) {
    return undefined;
  }
  return (context as Record<symbol, ContextOnlyState | undefined>)[stateKey];
}

export function createExecutionStateHelpers(_scope: RateLimitExecutionScope) {
  function createContextOnlyState(): ContextOnlyState {
    return {
      admitted: new Set(),
      denied: new Map(),
      inflight: new Map(),
      returnedInterfaceTypes: new Map(),
      executedReturnedInterfaceTypes: new Map(),
      executedRuntimeTypes: new Map(),
      interfaceConditionCache: new Map(),
      resolvedTypes: new Map(),
      occurrenceTargets: new WeakMap(),
      shareUses: new Map(),
      pendingReceipts: [],
    };
  }

  const objectTokens = new WeakMap<object, number>();
  let nextObjectToken = 1;

  function objectToken(value: unknown): string {
    if (value == null || (typeof value !== 'object' && typeof value !== 'function')) {
      return `p:${String(value)}`;
    }
    const object = value as object;
    let token = objectTokens.get(object);
    if (token == null) {
      token = nextObjectToken++;
      objectTokens.set(object, token);
    }
    return `o:${token}`;
  }

  function resolvedTypeKeys(
    occurrence: ReadonlyArray<string | number> | undefined,
    abstractName: string,
    value: unknown,
  ): string[] {
    if (!occurrence) {
      return [];
    }
    // Keep parent list indices so rows[0].node and rows[1].node stay distinct.
    // Do not also key the list field path: the same object can appear twice in
    // one list, and each occurrence needs its own decision.
    const cleaned = occurrence.filter(part => part !== '@');
    const token = objectToken(value);
    return [`${JSON.stringify(cleaned)}:${abstractName}:${token}`];
  }

  function wrapListOccurrence(state: ContextOnlyState | undefined, value: unknown): unknown {
    if (!state || value == null || typeof value !== 'object') {
      return value;
    }
    if (state.occurrenceTargets.has(value)) {
      return value;
    }
    const proxy = new Proxy(value, {});
    state.occurrenceTargets.set(proxy, value);
    return proxy;
  }

  function unwrapListOccurrence(state: ContextOnlyState | undefined, value: unknown): unknown {
    if (!state || value == null || typeof value !== 'object') {
      return value;
    }
    return state.occurrenceTargets.get(value) ?? value;
  }

  function storeResolvedType(
    state: ContextOnlyState,
    keys: readonly string[],
    value: unknown,
  ): void {
    for (const key of keys) {
      state.resolvedTypes.set(key, value);
    }
  }

  function memoizeResolvedType<T>(
    state: ContextOnlyState | undefined,
    occurrence: ReadonlyArray<string | number> | undefined,
    abstractName: string,
    value: unknown,
    resolve: () => T,
  ): T {
    const occurrenceWrapped =
      !!state && value != null && typeof value === 'object' && state.occurrenceTargets.has(value);
    // A list occurrence proxy is unique even when the executor path has no
    // item index, including when promised items finish out of order.
    const keys = occurrenceWrapped
      ? [`occ:${abstractName}:${objectToken(value)}`]
      : resolvedTypeKeys(occurrence, abstractName, value);
    if (!state || keys.length === 0) {
      return resolve();
    }
    for (const key of keys) {
      if (state.resolvedTypes.has(key)) {
        return state.resolvedTypes.get(key) as T;
      }
    }
    let resolved: T;
    try {
      resolved = resolve();
    } catch (error) {
      // Cache the first failure. A later executor call must replay it instead
      // of resolving the value again and dropping the original error.
      const pending = Promise.reject(error);
      pending.catch(() => undefined);
      storeResolvedType(state, keys, pending);
      throw error;
    }
    if (resolved != null && typeof (resolved as { then?: unknown }).then === 'function') {
      const pending = Promise.resolve(resolved).then(
        result => {
          storeResolvedType(state, keys, result);
          return result;
        },
        error => {
          const failed = Promise.reject(error);
          failed.catch(() => undefined);
          storeResolvedType(state, keys, failed);
          throw error;
        },
      );
      storeResolvedType(state, keys, pending);
      return pending as T;
    }
    storeResolvedType(state, keys, resolved);
    return resolved;
  }

  function beginShareUse(state: ContextOnlyState | undefined, key: string): void {
    if (!state) {
      return;
    }
    const current = state.shareUses.get(key) ?? { inflight: 0, successes: 0 };
    current.inflight += 1;
    state.shareUses.set(key, current);
  }

  function noteShareReceipt(
    state: ContextOnlyState | undefined,
    key: string,
    receipt: unknown,
  ): void {
    const current = state?.shareUses.get(key);
    if (current && current.receipt == null) {
      current.receipt = receipt;
    }
  }

  /** Finish one consumer. Returns the receipt when no consumer succeeded. */
  function finishShareUse(
    state: ContextOnlyState | undefined,
    key: string,
    succeeded: boolean,
  ): unknown {
    const current = state?.shareUses.get(key);
    if (!state || !current) {
      return undefined;
    }
    current.inflight -= 1;
    if (succeeded) {
      current.successes += 1;
    }
    if (current.inflight > 0 || current.successes > 0 || current.receipt == null) {
      return undefined;
    }
    const receipt = current.receipt;
    current.receipt = undefined;
    state.admitted.delete(key);
    return receipt;
  }

  function markContextOnlyAdmitted(state: ContextOnlyState | undefined, key: string): void {
    state?.admitted.add(key);
  }

  /**
   * Drop list indices / list markers so matching list items share one
   * context-only result. Keep string response keys (including aliases) so
   * distinct locations stay distinct. Works for both runtime info paths
   * (`users.0.secret`) and document paths from {@link getResponsePath}
   * (`users.@.secret` or `users.secret`).
   */
  function normalizeResponseAncestry(path: ReadonlyArray<string | number>): string[] {
    return path.filter((part): part is string => typeof part === 'string' && part !== '@');
  }

  function contextOnlyShareKey(
    fieldName: string,
    bucketKey: string,
    cost: unknown,
    responsePath: ReadonlyArray<string | number>,
    max: unknown,
  ): string {
    // Include resolved max so a looser admit cannot cover a stricter sibling
    // (arg-dependent maxFn / when on the same inherited bucket).
    return JSON.stringify([
      fieldName,
      bucketKey,
      String(cost ?? 1),
      normalizeResponseAncestry(responsePath),
      String(max ?? ''),
    ]);
  }

  function objectPathKey(path: ReadonlyArray<string | number>): string {
    return JSON.stringify(normalizeResponseAncestry(path));
  }

  /** Keep list indices so each list item owns its executed interface. */
  function indexedObjectPathKey(path: ReadonlyArray<string | number>): string {
    return JSON.stringify(path.filter(part => part !== '@'));
  }

  function interfaceMap(
    store: Map<string, Map<string, GraphQLInterfaceType>> | undefined,
    path: ReadonlyArray<string | number>,
  ): Map<string, GraphQLInterfaceType> {
    const key = objectPathKey(path);
    let current = store?.get(key);
    if (!current) {
      current = new Map();
      store?.set(key, current);
    }
    return current;
  }

  function recordReturnedInterface(
    state: ContextOnlyState | undefined,
    field: GraphQLField<unknown, unknown>,
    responsePath: ReadonlyArray<string | number>,
  ): void {
    const named = getNamedType(field.type);
    if (isInterfaceType(named)) {
      interfaceMap(state?.returnedInterfaceTypes, responsePath).set(named.name, named);
    }
  }

  function recordExecutedReturnedInterface(
    state: ContextOnlyState | undefined,
    field: GraphQLField<unknown, unknown>,
    responsePath: ReadonlyArray<string | number>,
    parentType: GraphQLResolveInfo['parentType'],
  ): void {
    const named = getNamedType(field.type);
    const store = state?.executedReturnedInterfaceTypes;
    if (!store) {
      return;
    }
    // An empty record means a concrete producer ran. That occurrence must not
    // fall back to an inactive interface candidate from another branch.
    const returned = new Map<string, GraphQLInterfaceType>();
    if (isInterfaceType(named)) {
      returned.set(named.name, named);
    } else if (isObjectType(named)) {
      // A concrete field can narrow an interface return, for example
      // Account.profile: Node implemented as UserAccount.profile: User.
      // Keep the declared interface that preflight already saw on this path.
      const declared = state?.returnedInterfaceTypes.get(objectPathKey(responsePath));
      if (declared && declared.size > 0) {
        // GraphQL 17 intersects object and interface parents to never after a
        // guard, so read interfaces through a widened value.
        const parent = parentType as GraphQLObjectType | GraphQLInterfaceType;
        const parentPath = responsePath.slice(0, -1);
        const executedParent = state?.executedReturnedInterfaceTypes.get(
          indexedObjectPathKey(parentPath),
        );
        const parents = isInterfaceType(parent)
          ? [parent, ...parent.getInterfaces()]
          : isObjectType(parent)
            ? parent.getInterfaces()
            : [];
        for (const owner of parents) {
          // A concrete parent implements many interfaces. Keep a declared
          // return only when this occurrence actually selected through that
          // owner, not merely because the runtime type implements it.
          const ownerSelected =
            parent.name === owner.name || executedParent?.has(owner.name) === true;
          if (!ownerSelected) {
            continue;
          }
          const parentField = owner.getFields()[field.name];
          if (!parentField) {
            continue;
          }
          const declaredReturn = getNamedType(parentField.type);
          if (
            isInterfaceType(declaredReturn) &&
            declared.has(declaredReturn.name) &&
            named.getInterfaces().some(iface => iface.name === declaredReturn.name)
          ) {
            returned.set(declaredReturn.name, declaredReturn);
          }
        }
      }
    }
    store.set(indexedObjectPathKey(responsePath), returned);
  }

  /**
   * Run a context-only bucket check once per key for this execution. Denied
   * results propagate to every sibling path; admitted keys skip re-check.
   */
  async function shareContextOnlyCheck(
    state: ContextOnlyState | undefined,
    key: string,
    run: () => Promise<GraphQLError | undefined>,
  ): Promise<GraphQLError | undefined> {
    if (!state) {
      return run();
    }
    const denied = state.denied.get(key);
    if (denied) {
      return denied;
    }
    if (state.admitted.has(key)) {
      return undefined;
    }
    let pending = state.inflight.get(key);
    if (!pending) {
      pending = (async () => {
        try {
          const error = await run();
          if (error) {
            state.denied.set(key, error);
          } else {
            state.admitted.add(key);
          }
          return error;
        } finally {
          state.inflight.delete(key);
        }
      })();
      state.inflight.set(key, pending);
    }
    return pending;
  }

  return {
    createContextOnlyState,
    memoizeResolvedType,
    beginShareUse,
    noteShareReceipt,
    finishShareUse,
    markContextOnlyAdmitted,
    contextOnlyShareKey,
    indexedObjectPathKey,
    objectPathKey,
    recordReturnedInterface,
    recordExecutedReturnedInterface,
    wrapListOccurrence,
    unwrapListOccurrence,
    shareContextOnlyCheck,
  };
}

export type ExecutionStateHelpers = ReturnType<typeof createExecutionStateHelpers>;

export function responsePathFromInfo(path: GraphQLResolveInfo['path']): Array<string | number> {
  const parts: Array<string | number> = [];
  let current: GraphQLResolveInfo['path'] | undefined = path;
  while (current) {
    parts.push(current.key);
    current = current.prev;
  }
  return parts.reverse();
}
