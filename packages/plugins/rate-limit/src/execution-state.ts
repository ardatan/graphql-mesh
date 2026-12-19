// eslint-disable-next-line import/no-nodejs-modules
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  getNamedType,
  isInterfaceType,
  type GraphQLAbstractType,
  type GraphQLError,
  type GraphQLField,
  type GraphQLFieldResolver,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
  type GraphQLTypeResolver,
} from 'graphql';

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
  // Execution fallbacks. Unconfigured fields must keep the caller's
  // fieldResolver, and abstract values must reuse one type decision per
  // field occurrence. resolveType can return different types for the same
  // object on different paths.
  fieldResolver?: GraphQLFieldResolver<unknown, unknown>;
  typeResolver?: GraphQLTypeResolver<unknown, unknown>;
  resolvedTypes: Map<string, unknown>;
};

export type RateLimitExecutionScope = {
  als: AsyncLocalStorage<ContextOnlyState>;
  // Schema resolveType wrappers key by the executor info path. Recording must
  // call the original resolver and key by the list-item occurrence instead.
  originalResolveTypes: WeakMap<GraphQLAbstractType, GraphQLTypeResolver<unknown, unknown>>;
};

export function createRateLimitExecutionScope(): RateLimitExecutionScope {
  return {
    als: new AsyncLocalStorage<ContextOnlyState>(),
    originalResolveTypes: new WeakMap(),
  };
}

export function createExecutionStateHelpers(scope: RateLimitExecutionScope) {
  const als = scope.als;
  function createContextOnlyState(): ContextOnlyState {
    return {
      admitted: new Set(),
      denied: new Map(),
      inflight: new Map(),
      returnedInterfaceTypes: new Map(),
      executedReturnedInterfaceTypes: new Map(),
      executedRuntimeTypes: new Map(),
      resolvedTypes: new Map(),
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

  function resolvedTypeKey(
    occurrence: ReadonlyArray<string | number> | undefined,
    abstractName: string,
    value: unknown,
  ): string | undefined {
    if (!occurrence) {
      return undefined;
    }
    // Executor resolveType paths omit list indices. Field names still separate
    // primary from secondary, and the object token separates list items.
    const fields = occurrence.filter((part): part is string => typeof part === 'string');
    return `${JSON.stringify(fields)}:${abstractName}:${objectToken(value)}`;
  }

  function memoizeResolvedType<T>(
    state: ContextOnlyState | undefined,
    occurrence: ReadonlyArray<string | number> | undefined,
    abstractName: string,
    value: unknown,
    resolve: () => T,
  ): T {
    const key = resolvedTypeKey(occurrence, abstractName, value);
    if (!state || !key) {
      return resolve();
    }
    if (state.resolvedTypes.has(key)) {
      return state.resolvedTypes.get(key) as T;
    }
    const resolved = resolve();
    if (resolved != null && typeof (resolved as { then?: unknown }).then === 'function') {
      const pending = Promise.resolve(resolved).then(result => {
        state.resolvedTypes.set(key, result);
        return result;
      });
      state.resolvedTypes.set(key, pending);
      return pending as T;
    }
    state.resolvedTypes.set(key, resolved);
    return resolved;
  }

  function markContextOnlyAdmitted(key: string): void {
    als.getStore()?.admitted.add(key);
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
    field: GraphQLField<unknown, unknown>,
    responsePath: ReadonlyArray<string | number>,
  ): void {
    const named = getNamedType(field.type);
    if (isInterfaceType(named)) {
      interfaceMap(als.getStore()?.returnedInterfaceTypes, responsePath).set(named.name, named);
    }
  }

  function recordExecutedReturnedInterface(
    field: GraphQLField<unknown, unknown>,
    responsePath: ReadonlyArray<string | number>,
  ): void {
    const named = getNamedType(field.type);
    if (!isInterfaceType(named)) {
      return;
    }
    const store = als.getStore()?.executedReturnedInterfaceTypes;
    if (!store) {
      return;
    }
    store.set(indexedObjectPathKey(responsePath), new Map([[named.name, named]]));
  }

  /**
   * Run a context-only bucket check once per key for this execution. Denied
   * results propagate to every sibling path; admitted keys skip re-check.
   */
  async function shareContextOnlyCheck(
    key: string,
    run: () => Promise<GraphQLError | undefined>,
  ): Promise<GraphQLError | undefined> {
    const state = als.getStore();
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
    markContextOnlyAdmitted,
    contextOnlyShareKey,
    indexedObjectPathKey,
    objectPathKey,
    recordReturnedInterface,
    recordExecutedReturnedInterface,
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
