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
  annotateExternalObject,
  getCoercedVariableValues,
  UNPATHED_ERRORS_SYMBOL,
} from '@graphql-tools/delegate';
import { CRITICAL_ERROR } from '@graphql-tools/executor';
import { memoize2, type ExecutionRequest } from '@graphql-tools/utils';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { executor } from './executor.js';

/** Set on context while backbone execute runs so root Islands skip proxying. */
export const BACKBONE_EXECUTING = Symbol.for('graphql-tools.stitch.backboneExecuting');

/** Schemas that already have root proxying installed (no schema mutation). */
const schemasWithRootProxying = new WeakSet<GraphQLSchema>();
/** Resolve fns installed by {@link installRootProxyingResolvers} (no fn mutation). */
const backboneRootProxies = new WeakSet<object>();
/** Pre-proxy root resolve for Islands — keyed by field object, no field mutation. */
const originalResolveByField = new WeakMap<object, GraphQLFieldResolver<any, any>>();

/** Per-request plan result/promise — keyed by context, no context mutation. */
const planResultByContext = new WeakMap<object, any>();
const planPromiseByContext = new WeakMap<object, MaybePromise<any>>();

/**
 * WeakMap key for sibling root fields in one execute.
 * Prefer `context` (yoga / callers always pass an object). When callers omit
 * `contextValue`, graphql-js still shares one `info.variableValues` object
 * across sibling resolvers — use that so we do not crash WeakMap and still
 * share one plan (duplicate hops otherwise).
 */
function planCacheKey(context: unknown, info: { variableValues?: unknown }): object | undefined {
  if (context != null && (typeof context === 'object' || typeof context === 'function')) {
    return context as object;
  }
  const variableValues = info.variableValues;
  if (
    variableValues != null &&
    (typeof variableValues === 'object' || typeof variableValues === 'function')
  ) {
    return variableValues as object;
  }
  return undefined;
}

/** Stable empty fragments map for memoize2 when `info.fragments` is absent. */
const EMPTY_FRAGMENTS: Record<string, FragmentDefinitionNode> = Object.freeze({});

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
): GraphQLError[] {
  if (!errors?.length) {
    return [];
  }
  const matched = errors.filter(error => !error.path?.length || error.path[0] === responseKey);
  // Nested hops can report the same path twice; AggregateError would join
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
  const existing = (target as any)[UNPATHED_ERRORS_SYMBOL] as GraphQLError[] | undefined;
  if (existing?.length) {
    existing.push(error);
  } else {
    annotateExternalObject(target, [error], undefined, Object.create(null));
  }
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
): void {
  for (const error of errors) {
    if (error.extensions?.[CRITICAL_ERROR]) {
      continue;
    }
    const path = error.path;
    if (!path?.length || path[0] !== responseKey) {
      pushUnpathedError(value, error);
      continue;
    }
    // path: [responseKey] → whole-field; [responseKey, leaf] → root object;
    // [responseKey, …, parent, leaf] → navigate to parent object.
    if (path.length <= 2) {
      pushUnpathedError(value, error);
      continue;
    }
    let target: any = value;
    for (let i = 1; i < path.length - 1; i++) {
      target = target?.[path[i] as string | number];
      if (target == null) {
        break;
      }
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
): any {
  const value = result?.data?.[responseKey as string];
  const fieldErrors = fieldErrorsForKey(result?.errors, responseKey).map(asThrowableGraphQLError);
  if (fieldErrors.length && value == null) {
    if (fieldErrors.length === 1) {
      throw fieldErrors[0];
    }
    throw new AggregateError(fieldErrors, fieldErrors.map(e => e.message).join(',\n'));
  }
  if (fieldErrors.length && value != null && typeof value === 'object' && !Array.isArray(value)) {
    stampFieldErrorsOnTree(value, responseKey, fieldErrors);
  }
  return value;
}

/**
 * Subgraph execution returns external (serialized) leaf values. Convert them to
 * the gateway's internal representation before graphql-js completes the field —
 * same as classic `resolveExternalValue` for leaf types — so custom scalar
 * serialize/parseValue pairs are not double-applied.
 */
function toGatewayInternalValue(value: any, returnType: GraphQLOutputType): any {
  if (value == null) {
    return value;
  }
  const type = getNullableType(returnType);
  if (isLeafType(type)) {
    try {
      return type.parseValue(value);
    } catch {
      return null;
    }
  }
  if (isListType(type) && Array.isArray(value)) {
    return value.map(item => toGatewayInternalValue(item, type.ofType));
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
              Object.values(info.fragments ?? {}).some(f =>
                selectionHasDeferOrStream(f.selectionSet.selections),
              )))
        ) {
          return previousResolve(root, args, context, info);
        }
        // Nested Query/Mutation fields (nestedRootTypes, RenameRootTypes) must
        // not re-enter the plan — path.prev means we are not at operation root.
        if (info?.path?.prev != null) {
          return previousResolve(root, args, context, info);
        }
        const responseKey = info.path.key;
        const cacheKey = planCacheKey(context, info);

        // Share one plan across sibling roots. Never fall through to classic
        // proxying while a plan is in flight - that re-delegates e.g.
        // topProducts and schedules a duplicate inventory mergeFields hop.
        // Root Islands call getOriginalRootResolve() so they do not hit this.
        if (cacheKey) {
          const cached = planResultByContext.get(cacheKey);
          if (cached != null) {
            return toGatewayInternalValue(
              applyBackboneResult(cached, responseKey),
              info.returnType,
            );
          }
        }

        let pending = cacheKey ? planPromiseByContext.get(cacheKey) : undefined;
        if (!pending) {
          // GraphQL 17: info.variableValues is `{ coerced, sources }` — unwrap
          // so File/upload scalars and other runtime values reach subgraphs
          // (same as classic delegate/createRequest).
          const request: ExecutionRequest = {
            document: memoizedRootProxyDocument(info.operation, info.fragments ?? EMPTY_FRAGMENTS),
            variables: getCoercedVariableValues(info.variableValues) ?? {},
            context,
            rootValue: root,
            operationName: info.operation.name?.value,
            // Shared executor: omit schema → request.info.schema.
            info,
          };
          // Sync backbone results stay sync (fakePromise) - no Promise.resolve
          // microtask. Share one MaybePromise across sibling root fields.
          pending = handleMaybePromise(
            () => executor(request),
            result => {
              if (cacheKey) {
                planResultByContext.set(cacheKey, result);
              }
              return result;
            },
          );
          if (cacheKey) {
            planPromiseByContext.set(cacheKey, pending);
          }
        }
        return handleMaybePromise(
          () => pending,
          result =>
            toGatewayInternalValue(applyBackboneResult(result, responseKey), info.returnType),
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
