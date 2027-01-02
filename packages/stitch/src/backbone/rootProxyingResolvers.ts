import {
  defaultFieldResolver,
  getNullableType,
  GraphQLError,
  isLeafType,
  isListType,
  isObjectType,
  Kind,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLFieldResolver,
  type GraphQLOutputType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionNode,
} from 'graphql';
import {
  annotateExternalObject as annotateExternalObjectImport,
  UNPATHED_ERRORS_SYMBOL as UNPATHED_ERRORS_SYMBOL_IMPORT,
} from '@graphql-tools/delegate';
import { CRITICAL_ERROR } from '@graphql-tools/executor';
import { memoize2, type ExecutionRequest } from '@graphql-tools/utils';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { getProxyPlan, resolveNestedRootField } from './execute/nestedRoot/proxy.js';
import { LOCAL_ROOT_LEAF_KEYS } from './execute/symbols.js';
import { executor } from './executor.js';
import { schemaNestsQueryType } from './plan/nestedRoot/schema.js';
import { EMPTY_FRAGMENTS } from './types.js';

// Capture live ESM bindings once (vitest / Vite module-runner export-getter tax).
const annotateExternalObject = annotateExternalObjectImport;
const UNPATHED_ERRORS_SYMBOL = UNPATHED_ERRORS_SYMBOL_IMPORT;

/** Schemas that already have root proxying installed (no schema mutation). */
const schemasWithRootProxying = new WeakSet<GraphQLSchema>();
/** Resolve fns installed by {@link installRootProxyingResolvers} (no fn mutation). */
const backboneRootProxies = new WeakSet<object>();
/** Pre-proxy root resolve for Islands — keyed by field object, no field mutation. */
const originalResolveByField = new WeakMap<object, GraphQLFieldResolver<any, any>>();

/**
 * Per-execution identity for sibling root fields. Prefer graphql-js
 * `variableValues` (allocated per execute, shared by siblings) so a reused
 * application `context` cannot join another request's pending/completed plan.
 * Fall back to context only when variableValues is absent.
 */
function planCacheKey(context: unknown, info: { variableValues?: unknown }): object | undefined {
  const variableValues = info.variableValues;
  if (
    variableValues != null &&
    (typeof variableValues === 'object' || typeof variableValues === 'function')
  ) {
    return variableValues as object;
  }
  if (context != null && (typeof context === 'object' || typeof context === 'function')) {
    return context as object;
  }
  return undefined;
}

/**
 * Stable document per (operation, fragments) so plan cache can key by
 * `request.document` (root proxies used to rebuild a fresh Document every call).
 */
const memoizedRootProxyDocument = memoize2(function memoizedRootProxyDocument(
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
): DocumentNode {
  return {
    kind: Kind.DOCUMENT,
    definitions: [operation, ...Object.values(fragments)],
  };
});

function selectionHasDeferOrStream(selections: readonly SelectionNode[]): boolean {
  const stack = [...selections];
  while (stack.length) {
    const sel = stack.pop()!;
    if (
      'directives' in sel &&
      sel.directives?.some(d => d.name.value === 'defer' || d.name.value === 'stream')
    ) {
      return true;
    }
    if ((sel.kind === Kind.FIELD || sel.kind === Kind.INLINE_FRAGMENT) && sel.selectionSet) {
      stack.push(...sel.selectionSet.selections);
    }
  }
  return false;
}

function fieldErrorsForKey(
  errors: ReadonlyArray<GraphQLError> | undefined,
  responseKey: string | number,
  depth: number,
): GraphQLError[] {
  if (!errors?.length) {
    return [];
  }
  const matched = errors.filter(
    error => !error.path || error.path.length <= depth || error.path[depth] === responseKey,
  );
  // Nested nodes can report the same path twice; AggregateError would join
  // messages and drop extensions (nested errors suite).
  const seen = new Set<string>();
  const deduped: GraphQLError[] = [];
  for (const error of matched) {
    const key = `${error.message}\0${(error.path ?? []).join('.')}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    deduped.push(error);
  }
  return deduped;
}

/** Attach one error onto an object's UNPATHED_ERRORS_SYMBOL list. */
function pushUnpathedError(target: object, error: GraphQLError): void {
  // Distinguish empty annotated arrays from unannotated objects so we keep
  // OBJECT_SUBSCHEMA_SYMBOL / FIELD_SUBSCHEMA_MAP_SYMBOL when already set.
  if (UNPATHED_ERRORS_SYMBOL in (target as object)) {
    const existing = (target as any)[UNPATHED_ERRORS_SYMBOL] as GraphQLError[] | undefined;
    if (Array.isArray(existing)) {
      existing.push(error);
    } else {
      (target as any)[UNPATHED_ERRORS_SYMBOL] = [error];
    }
    return;
  }
  annotateExternalObject(target, [error], undefined, Object.create(null));
}

/**
 * Stamp plan errors onto the object that owns each null leaf.
 * Deep paths (`propertyById.bookings.0.error`) must land on the booking
 * object — stamping everything on the root makes `reportUnpathedErrorsViaNull`
 * only fire for root-level null leaves (Property.error), never Booking.error.
 */
function stampFieldErrorsOnTree(
  value: Record<string, any>,
  responseKey: string | number,
  errors: readonly GraphQLError[],
  depth: number,
): void {
  for (const error of errors) {
    if (error.extensions?.[CRITICAL_ERROR]) {
      continue;
    }
    const path = error.path;
    if (!path || path[depth] !== responseKey) {
      pushUnpathedError(value, error);
      continue;
    }
    // path: [responseKey] → whole-field; [responseKey, leaf] → root object;
    // [responseKey, …, parent, leaf] → navigate to parent object.
    if (path.length <= depth + 2) {
      pushUnpathedError(value, error);
      continue;
    }
    // Walk to the object that owns the failed leaf. If a non-null child already
    // nulled its parent (`owner` after `email`), stamp the nearest surviving
    // ancestor so resolving that null parent reports the original error.
    let target: any = value;
    for (let i = depth + 1; i < path.length - 1; i++) {
      const next = target?.[path[i] as string | number];
      if (next == null || typeof next !== 'object') {
        break;
      }
      target = next;
    }
    if (target != null && typeof target === 'object') {
      pushUnpathedError(target, error);
    } else {
      pushUnpathedError(value, error);
    }
  }
}

/**
 * Surface backbone plan errors through stock graphql-js field resolution:
 * - null field value -> throw (graphql-js nulls + records the error)
 * - partial object -> stamp UNPATHED_ERRORS so nested merged resolvers report
 *   them via resolveExternalValue (classic parity)
 */
function asThrowableGraphQLError(error: GraphQLError | Error | Record<string, any>): GraphQLError {
  if (error instanceof GraphQLError) {
    return error;
  }
  if (error instanceof Error) {
    return new GraphQLError(error.message, { originalError: error });
  }
  // Plain executor payloads `{ message, path, extensions }` — graphql-js would
  // wrap as "Unexpected error value" if thrown as-is.
  const message =
    typeof (error as any)?.message === 'string' ? (error as any).message : String(error);
  return new GraphQLError(message, {
    path: Array.isArray((error as any)?.path) ? (error as any).path : undefined,
    extensions:
      (error as any)?.extensions != null && typeof (error as any).extensions === 'object'
        ? (error as any).extensions
        : undefined,
  });
}

function applyBackboneResult(
  result: { data?: Record<string, any> | null; errors?: GraphQLError[] } | null,
  responseKey: string | number,
  /** Response keys before `responseKey` in the error paths of `result`. */
  depth = 0,
): any {
  const value = result?.data?.[responseKey as string];
  const fieldErrors = fieldErrorsForKey(result?.errors, responseKey, depth).map(
    asThrowableGraphQLError,
  );
  if (fieldErrors.length && value == null) {
    if (fieldErrors.length === 1) {
      throw fieldErrors[0];
    }
    throw new AggregateError(fieldErrors, fieldErrors.map(e => e.message).join(',\n'));
  }
  if (fieldErrors.length && value != null && typeof value === 'object') {
    if (Array.isArray(value)) {
      // List-valued roots: whole-root → array; whole-item / field-in-item → item.
      for (const error of fieldErrors) {
        if (error.extensions?.[CRITICAL_ERROR]) {
          continue;
        }
        const path = error.path;
        if (!path || path[depth] !== responseKey || path.length === depth + 1) {
          pushUnpathedError(value, error);
          continue;
        }
        // Failed list slot (`['items', 0]` or nested `['items', 0, 1]` → null):
        // put the Error in that numeric slot so completion reports it (siblings stay).
        const lastSeg = path[path.length - 1];
        if (typeof lastSeg === 'number') {
          let parentArr: any = value;
          let ok = true;
          for (let i = depth + 1; i < path.length - 1; i++) {
            parentArr = parentArr?.[path[i] as string | number];
            if (parentArr == null) {
              ok = false;
              break;
            }
          }
          if (ok && Array.isArray(parentArr) && parentArr[lastSeg] == null) {
            parentArr[lastSeg] = error;
            continue;
          }
        }
        let target: any = value;
        // Walk to parent of the leaf for object-field errors inside list items.
        // Stop at the nearest surviving ancestor when a parent is already null.
        const last = path.length - 1;
        for (let i = depth + 1; i < last; i++) {
          const next = target?.[path[i] as string | number];
          if (next == null || typeof next !== 'object') {
            break;
          }
          target = next;
        }
        if (target != null && typeof target === 'object') {
          pushUnpathedError(target, error);
        } else {
          pushUnpathedError(value, error);
        }
      }
    } else {
      stampFieldErrorsOnTree(value, responseKey, fieldErrors, depth);
    }
  }
  return value;
}

function isLocalRootLeafResult(
  result: { data?: Record<string, any> | null } | null | undefined,
  responseKey: string | number,
): boolean {
  if (result?.data == null || typeof responseKey !== 'string') {
    return false;
  }
  const keys = (result.data as any)[LOCAL_ROOT_LEAF_KEYS] as Set<string> | undefined;
  return keys?.has(responseKey) === true;
}

/**
 * Convert root leaf values to gateway-internal form before graphql-js completes
 * the field — same as classic `resolveExternalValue` for leaf types.
 *
 * Delegated Fetch payloads are external (wire) and go through `parseValue`
 * once. Local Island root leaves stay gateway-internal (marked via
 * LOCAL_ROOT_LEAF_KEYS) so graphql-js can `serialize` once — do not require
 * the serialized wire form to pass input coercion. Direct executor projection
 * serializes local leaves for clients. Never serialize here.
 */
function toGatewayInternalValue(
  value: any,
  returnType: GraphQLOutputType,
  localRootLeaf = false,
): any {
  if (value == null) {
    return value;
  }
  if (value instanceof Error) {
    return value;
  }
  const type = getNullableType(returnType);
  if (isLeafType(type)) {
    if (localRootLeaf) {
      return value;
    }
    try {
      return type.parseValue(value);
    } catch {
      return null;
    }
  }
  if (isListType(type) && Array.isArray(value)) {
    return value.map(item => toGatewayInternalValue(item, type.ofType, localRootLeaf));
  }
  return value;
}

/**
 * Install root Query/Mutation proxying resolvers so stock graphql-js `execute`
 * proxies once into the shared {@link executor}, then returns cached
 * root values — same idea as wrapSchema's proxying resolvers, but the target
 * is the backbone rather than a single subgraph.
 * Subscription roots are left alone (schema subscribe / backbone schema path).
 * Does not store a per-schema Executor.
 */
export function installRootProxyingResolvers(schema: GraphQLSchema): GraphQLSchema {
  // Attach-once after filter / onStitchedSchema. External post-stitch mapSchema
  // is unsupported — original resolve lives in a WeakMap for Islands.
  if (schemasWithRootProxying.has(schema)) {
    return schema;
  }
  schemasWithRootProxying.add(schema);

  // Per-schema plan caches so concurrent schemas cannot join each other's plans
  // even when falling back to a shared application context key.
  const planResultByExecution = new WeakMap<object, any>();
  const planPromiseByExecution = new WeakMap<object, MaybePromise<any>>();

  for (const op of ['query', 'mutation'] as const) {
    const rootType = op === 'query' ? schema.getQueryType() : schema.getMutationType();
    if (!rootType || !isObjectType(rootType)) {
      continue;
    }
    const fields = rootType.getFields();
    for (const fieldName of Object.keys(fields)) {
      const field = fields[fieldName]!;
      const resolveFn = field.resolve ?? defaultFieldResolver;
      // Already proxied — do not nest (would recurse when Islands call original).
      if (typeof resolveFn === 'function' && backboneRootProxies.has(resolveFn)) {
        continue;
      }
      const previousResolve: GraphQLFieldResolver<any, any> = resolveFn;
      originalResolveByField.set(field, previousResolve);
      const proxy: GraphQLFieldResolver<any, any> = function backboneRootProxyingResolver(
        root,
        args,
        context,
        info,
      ) {
        // @defer/@stream: classic incremental execute. The backbone executor
        // falls back to schemaExecutor for these, which would re-enter this
        // proxy and recurse forever if we ran the plan here.
        // Same for schema introspection roots if they were ever attached as
        // fields — keep previousResolve so createDefaultExecutor cannot loop.
        if (
          info?.fieldName === '__schema' ||
          info?.fieldName === '__type' ||
          (info?.operation?.selectionSet &&
            (selectionHasDeferOrStream(info.operation.selectionSet.selections) ||
              Object.values(info.fragments ?? EMPTY_FRAGMENTS).some(f =>
                selectionHasDeferOrStream(f.selectionSet.selections),
              )))
        ) {
          return previousResolve(root, args, context, info);
        }
        // Nested Query/Mutation fields (nestedRootTypes, RenameRootTypes) must
        // not re-enter the plan — path.prev means we are not at operation root.
        if (info?.path?.prev != null) {
          const nested =
            op === 'query' && schemaNestsQueryType(info.schema)
              ? resolveNestedRootField(
                  context,
                  info,
                  memoizedRootProxyDocument(info.operation, info.fragments ?? EMPTY_FRAGMENTS),
                  (result, depth) => applyBackboneResult(result as any, info.path.key, depth),
                  (value, result) =>
                    toGatewayInternalValue(
                      value,
                      info.returnType,
                      isLocalRootLeafResult(result, info.path.key),
                    ),
                )
              : undefined;
          return nested != null ? nested() : previousResolve(root, args, context, info);
        }
        const responseKey = info.path.key;
        const document = memoizedRootProxyDocument(
          info.operation,
          info.fragments ?? EMPTY_FRAGMENTS,
        );
        const serialDocument =
          op === 'mutation' && schemaNestsQueryType(info.schema)
            ? getProxyPlan(info, context, document)?.serialOperations?.find(
                operation => operation.responseKey === responseKey,
              )?.document
            : undefined;
        // graphql-js finishes this field before the next one, so no result is shared.
        const cacheKey = serialDocument != null ? undefined : planCacheKey(context, info);

        // Share one plan across sibling roots. Never fall through to classic
        // proxying while a plan is in flight - that re-delegates e.g.
        // topProducts and schedules a duplicate inventory mergeFields node.
        // Root Islands call getOriginalRootResolve() so they do not hit this.
        if (cacheKey) {
          const cached = planResultByExecution.get(cacheKey);
          if (cached != null) {
            return toGatewayInternalValue(
              applyBackboneResult(cached, responseKey),
              info.returnType,
              isLocalRootLeafResult(cached, responseKey),
            );
          }
        }

        let pending = cacheKey ? planPromiseByExecution.get(cacheKey) : undefined;
        if (!pending) {
          // Upstream execute already coerced. Pass `info` so the backbone reads
          // coerced values from `info.variableValues`. Yoga's uncoerced variables
          // are already on the context. Forward them as request.variables.
          // Do not coerce again here.
          const request: ExecutionRequest = {
            document: serialDocument ?? document,
            context,
            rootValue: root,
            operationName: info.operation.name?.value,
            variables: context?.params?.variables,
            // Shared executor: omit schema → request.info.schema.
            info,
            // Propagate client abort into proxied subgraph Fetches.
            signal: typeof info.getAbortSignal === 'function' ? info.getAbortSignal() : undefined,
          };
          // Sync backbone results stay sync (fakePromise) - no Promise.resolve
          // microtask. Share one MaybePromise across sibling root fields.
          pending = handleMaybePromise(
            () => executor(request, info.schema, true),
            result => {
              if (cacheKey) {
                planResultByExecution.set(cacheKey, result);
              }
              return result;
            },
          );
          if (cacheKey) {
            planPromiseByExecution.set(cacheKey, pending);
          }
        }
        return handleMaybePromise(
          () => pending,
          result =>
            toGatewayInternalValue(
              applyBackboneResult(result, responseKey),
              info.returnType,
              isLocalRootLeafResult(result, responseKey),
            ),
        );
      };
      backboneRootProxies.add(proxy);
      field.resolve = proxy;
    }
  }
  return schema;
}

/** Original root resolver before backbone proxying (Island local). */
export function getOriginalRootResolve(field: {
  resolve?: GraphQLFieldResolver<any, any>;
}): GraphQLFieldResolver<any, any> | undefined {
  return originalResolveByField.get(field);
}
