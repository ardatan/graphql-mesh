import { GraphQLError, isNullableType } from 'graphql';
import type { FieldNode, SelectionSetNode } from 'graphql';
import {
  OBJECT_SUBSCHEMA_SYMBOL as OBJECT_SUBSCHEMA_SYMBOL_IMPORT,
  toClientPath,
} from '@graphql-tools/delegate';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { getDefinedRootType, relocatedError } from '@graphql-tools/utils';
import { stitchKeyFieldNameFromAlias } from '../stitchKeyAlias.js';
import type { BackboneExecutionContext, PathSegment, StitchLeafKeyNode } from '../types.js';
import { leafKeysFromSelection } from './leafKeys.js';
import { parentHasMergeKeys } from './mergeKeys.js';

const OBJECT_SUBSCHEMA_SYMBOL = OBJECT_SUBSCHEMA_SYMBOL_IMPORT;

/**
 * Locate subgraph / plugin errors onto the gateway root field path (classic
 * checkResultAndHandleErrors parity). Preserve plugin extensions (COST_*).
 */
export function locateRootFieldErrors(
  errors: readonly GraphQLError[],
  responseKey: string,
  fieldNode: FieldNode,
  /** Merge-key leaves to skip when expanding whole-root errors (keep `fail`, skip `id`). */
  skipLeafKeys: readonly string[] = [],
  leafSelection?: readonly StitchLeafKeyNode[],
  ctx?: BackboneExecutionContext,
): GraphQLError[] {
  const leafKeys = (
    leafSelection != null ? leafKeysFromSelection(leafSelection, undefined, undefined, ctx) : []
  ).filter(k => !skipLeafKeys.includes(k));
  const expandWholeRootError = (gqlError: GraphQLError): GraphQLError[] => {
    // Shared-root Parallel / typeMerging: only expand onto payload leaves when
    // this node has merge keys (`skipLeafKeys`) — e.g. throw at `[userById]` →
    // `['userById','fail']`, not `['userById','id']`. Plain root fetches
    // (OpenAPI/connect) keep a single error at `[responseKey]`.
    if (
      skipLeafKeys.length > 0 &&
      leafKeys.length &&
      (!gqlError.path?.length || gqlError.path.length === 1)
    ) {
      return leafKeys.map(
        leaf =>
          new GraphQLError(gqlError.message, {
            originalError: gqlError,
            nodes: gqlError.nodes,
            source: gqlError.source,
            positions: gqlError.positions,
            path: [responseKey, leaf],
            extensions: gqlError.extensions,
          }),
      );
    }
    return [
      new GraphQLError(gqlError.message, {
        originalError: gqlError,
        nodes: gqlError.nodes,
        source: gqlError.source,
        positions: gqlError.positions,
        path: [responseKey],
        extensions: gqlError.extensions,
      }),
    ];
  };
  return errors.flatMap(error => {
    const gqlError =
      error instanceof GraphQLError
        ? error
        : new GraphQLError(
            typeof (error as any)?.message === 'string' ? (error as any).message : String(error),
            {
              path: Array.isArray((error as any)?.path) ? (error as any).path : undefined,
              extensions:
                (error as any)?.extensions != null && typeof (error as any).extensions === 'object'
                  ? (error as any).extensions
                  : undefined,
            },
          );
    if (gqlError.path?.length) {
      if (gqlError.path[0] === responseKey) {
        // Already under this root: keep nested paths; expand bare `[responseKey]`.
        if (gqlError.path.length === 1 && leafKeys.length) {
          return expandWholeRootError(gqlError);
        }
        return [gqlError];
      }
      return [relocatedError(gqlError, [responseKey, ...gqlError.path])];
    }
    // Preserve original nodes/locations (often absent for transport errors);
    // attach gateway path — expand onto selected leaves when present.
    return expandWholeRootError(gqlError);
  });
}

/** Build a graphql-js response path linked list from path segments. */
export function responsePathFromSegments(
  segments: ReadonlyArray<string | number>,
  leafTypename?: string,
): { prev: any; key: string | number; typename?: string } | undefined {
  let path: { prev: any; key: string | number; typename?: string } | undefined;
  for (let i = 0; i < segments.length; i++) {
    path = {
      prev: path,
      key: segments[i]!,
      typename: i === segments.length - 1 ? leafTypename : undefined,
    };
  }
  return path;
}

/**
 * Keep deeper GraphQLError.path segments under `basePath` when relocating.
 * Prefer `basePath` as a prefix / contiguous subsequence. Fall back to the
 * first (not last) occurrence of the walk leaf so repeated keys
 * (`profile.profile.name`) keep the inner segments — `lastIndexOf` dropped them.
 *
 * When `resultPathSegments` is set (post-`resultPath` extract), strip those
 * consumed projection segments from the source-relative path first so the
 * walk-leaf fallback cannot latch onto an earlier `items.0` index and repeat
 * projected segments under the gateway path.
 */
export function errorPathSuffixUnder(
  original: ReadonlyArray<string | number> | undefined,
  basePath: ReadonlyArray<string | number>,
  resultPathSegments?: readonly string[],
): ReadonlyArray<string | number> {
  if (!original?.length || !basePath.length) {
    return [];
  }
  let path: ReadonlyArray<string | number> = original;
  if (resultPathSegments?.length) {
    // Prefer stripping after the known gateway/delegation prefix (`basePath`)
    // so an aliased root that shares a name with `resultPath` is not removed
    // (e.g. `profile.projected.profile…` with result:`profile`).
    let stripped = false;
    for (let start = 0; start <= original.length - basePath.length; start++) {
      if (!basePath.every((seg, i) => original[start + i] === seg)) {
        continue;
      }
      const afterBase = start + basePath.length;
      if (
        afterBase + resultPathSegments.length <= original.length &&
        resultPathSegments.every((seg, i) => String(original[afterBase + i]) === seg)
      ) {
        path = [
          ...original.slice(0, afterBase),
          ...original.slice(afterBase + resultPathSegments.length),
        ];
        stripped = true;
        break;
      }
    }
    if (!stripped) {
      // Source-relative paths often omit the gateway prefix — first match.
      for (let start = 0; start <= original.length - resultPathSegments.length; start++) {
        if (resultPathSegments.every((seg, i) => String(original[start + i]) === seg)) {
          path = [
            ...original.slice(0, start),
            ...original.slice(start + resultPathSegments.length),
          ];
          break;
        }
      }
    }
  }
  if (path.length > basePath.length && basePath.every((seg, i) => path[i] === seg)) {
    return path.slice(basePath.length);
  }
  for (let start = 0; start <= path.length - basePath.length; start++) {
    if (basePath.every((seg, i) => path[start + i] === seg)) {
      return path.slice(start + basePath.length);
    }
  }
  // Source-relative paths (post-`resultPath` extract) often share only the
  // walk leaf with the gateway path — take the suffix after its first hit.
  const walkLeaf = basePath[basePath.length - 1]!;
  const idx = path.indexOf(walkLeaf);
  if (idx >= 0 && idx < path.length - 1) {
    return path.slice(idx + 1);
  }
  return [];
}

/**
 * `delegateToSchema` / checkResultAndHandleErrors embeds GraphQLError leaves in
 * the returned object tree. Classic graphql-js completion reports those; the
 * backbone projects them to `null` without touching `ctx.errors`. Lift them out
 * so nested Island errors (Booking.error under Property.bookings) surface.
 *
 * A non-null failure can sit on a parent: the leaf is found at `store`, while
 * the error still carries `store.orders`. Keep that deeper path when it starts
 * with the position where the leaf was found. Alias remapping later rewrites
 * internal names on the kept path.
 */
function pathOfLiftedEmbeddedError(
  error: Error,
  foundAt: Array<string | number>,
): Array<string | number> {
  const original = error instanceof GraphQLError ? error.path : undefined;
  if (
    original != null &&
    original.length > foundAt.length &&
    foundAt.every((segment, index) => original[index] === segment)
  ) {
    return original.slice() as Array<string | number>;
  }
  return foundAt;
}

export function errorFromEmbeddedLeaf(error: Error, path: Array<string | number>): GraphQLError {
  const liftedPath = pathOfLiftedEmbeddedError(error, path);
  if (error instanceof GraphQLError) {
    return new GraphQLError(error.message, {
      originalError: error.originalError ?? error,
      nodes: error.nodes,
      source: error.source,
      positions: error.positions,
      path: liftedPath,
      extensions: error.extensions,
    });
  }
  return new GraphQLError(error.message, {
    originalError: error,
    path: liftedPath,
  });
}

/**
 * Classic merge resolvers embed GraphQLError leaves in the payload
 * (`account.balance`, `invoice`). Root-proxy execute then projects that tree
 * for graphql-js: a leaf Error becomes silent `null`, and an object Error is
 * turned into a plain `toJSON()` record. Lift those leaves onto gateway paths
 * and replace them with `null` before projection. Mutates in place so
 * ExternalObject symbols on parent objects survive.
 */
export function liftEmbeddedFieldErrors(
  value: any,
  path: Array<string | number>,
  errors: Error[],
  seen: WeakSet<object> = new WeakSet(),
  /** Errors already lifted from an object, for its other response paths. */
  liftedByObject: Map<object, { errors: Error[]; depth: number }> = new Map(),
): void {
  if (value == null || typeof value !== 'object' || value instanceof Error) {
    return;
  }
  if (seen.has(value)) {
    const lifted = liftedByObject.get(value);
    for (const error of lifted?.errors ?? []) {
      const suffix = (error as GraphQLError).path!.slice(lifted!.depth);
      errors.push(errorFromEmbeddedLeaf(error, [...path, ...suffix]));
    }
    return;
  }
  seen.add(value);
  const firstError = errors.length;
  liftFromChildren(value, path, errors, seen, liftedByObject);
  if (errors.length > firstError) {
    liftedByObject.set(value, { errors: errors.slice(firstError), depth: path.length });
  }
}

function liftFromChildren(
  value: any,
  path: Array<string | number>,
  errors: Error[],
  seen: WeakSet<object>,
  liftedByObject: Map<object, { errors: Error[]; depth: number }>,
): void {
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      const child = value[i];
      if (child instanceof Error) {
        errors.push(errorFromEmbeddedLeaf(child, [...path, i] as Array<string | number>));
        value[i] = null;
      } else {
        liftEmbeddedFieldErrors(child, [...path, i], errors, seen, liftedByObject);
      }
    }
    return;
  }
  for (const key of Object.keys(value)) {
    const child = value[key];
    const childPath = [...path, key] as Array<string | number>;
    if (child instanceof Error) {
      errors.push(errorFromEmbeddedLeaf(child, childPath));
      value[key] = null;
    } else {
      liftEmbeddedFieldErrors(child, childPath, errors, seen, liftedByObject);
    }
  }
}

export function harvestEmbeddedErrors(
  value: any,
  path: ReadonlyArray<string | number>,
  errors: Error[],
  seen: WeakSet<object> = new WeakSet(),
  /**
   * When true, always relocate errors onto `path` (ignore GraphQLError.path).
   * Used after `extractResolveToResult` so pre-extraction paths (e.g. `items.0`)
   * do not leak into the gateway response path.
   */
  relocateToPath = false,
  /** Consumed `@resolveTo(result:)` segments; strip before suffix fallback. */
  resultPathSegments?: readonly string[],
): any {
  if (value == null) {
    return value;
  }
  if (value instanceof Error) {
    if (value instanceof GraphQLError) {
      let relocatedPath: ReadonlyArray<string | number> = path;
      if (relocateToPath) {
        // Null-bubbled errors keep a deeper original path (e.g. profile.name
        // while the value sits at profile). Preserve that suffix under the
        // walk path so fan-out does not stop at the nullable ancestor.
        const suffix = errorPathSuffixUnder(value.path, path, resultPathSegments);
        if (suffix.length) {
          relocatedPath = [...path, ...suffix];
        }
      }
      errors.push(
        relocateToPath || !value.path?.length
          ? new GraphQLError(value.message, {
              originalError: value.originalError ?? value,
              nodes: value.nodes,
              source: value.source,
              positions: value.positions,
              path: relocatedPath,
              extensions: value.extensions,
            })
          : value,
      );
    } else {
      errors.push(
        new GraphQLError(value.message, {
          originalError: value,
          path: path as ReadonlyArray<string | number>,
        }),
      );
    }
    return null;
  }
  if (typeof value === 'object') {
    // Stack-only cycle guard: shared records at different response positions
    // must each harvest their own errors (e.g. `[shared, shared]`).
    if (seen.has(value)) {
      return value;
    }
    seen.add(value);
  }
  try {
    if (Array.isArray(value)) {
      // Copy-on-write: never assign into resolver-owned / frozen arrays.
      let out: any[] | null = null;
      for (let i = 0; i < value.length; i++) {
        const next = harvestEmbeddedErrors(
          value[i],
          [...path, i] as Array<string | number>,
          errors,
          seen,
          relocateToPath,
          resultPathSegments,
        );
        if (next !== value[i]) {
          if (!out) {
            out = value.slice();
          }
          out[i] = next;
        }
      }
      return out ?? value;
    }
    if (typeof value === 'object') {
      // Only walk plain / ExternalObject records — skip Date, Buffer, etc.
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        return value;
      }
      // Copy-on-write: frozen resolver records must not be mutated in place.
      let out: Record<string, any> | null = null;
      for (const key of Object.keys(value as object)) {
        const next = harvestEmbeddedErrors(
          value[key],
          [...path, key] as Array<string | number>,
          errors,
          seen,
          relocateToPath,
          resultPathSegments,
        );
        if (next !== value[key]) {
          if (!out) {
            out = Object.assign(Object.create(null), value) as Record<string, any>;
          }
          out[key] = next;
        }
      }
      return out ?? value;
    }
    return value;
  } finally {
    if (typeof value === 'object' && value != null) {
      seen.delete(value);
    }
  }
}

export function isGraphQLErrorLike(err: unknown): err is GraphQLError {
  return (
    err instanceof GraphQLError ||
    (typeof err === 'object' &&
      err != null &&
      typeof (err as { message?: unknown }).message === 'string' &&
      'extensions' in err)
  );
}

/**
 * Preserve GraphQLError extensions from onSubgraphExecute plugins (demand
 * control COST_*). Only synthesize DOWNSTREAM_SERVICE_ERROR for unknown throws.
 */
export function errorFromFetchThrow(
  err: unknown,
  subschema: Subschema,
  responseKey: string,
  fieldNode?: FieldNode,
): GraphQLError {
  if (err instanceof GraphQLError || isGraphQLErrorLike(err)) {
    const gqlErr = err as GraphQLError;
    return new GraphQLError(gqlErr.message, {
      originalError: gqlErr instanceof Error ? gqlErr : undefined,
      nodes: gqlErr.nodes?.length ? gqlErr.nodes : fieldNode ? [fieldNode] : undefined,
      source: gqlErr.source,
      positions: gqlErr.positions,
      path: gqlErr.path?.length ? gqlErr.path : [responseKey],
      extensions: gqlErr.extensions,
    });
  }
  return new GraphQLError(err instanceof Error ? err.message : String(err), {
    originalError: err instanceof Error ? err : undefined,
    nodes: fieldNode ? [fieldNode] : undefined,
    path: [responseKey],
    extensions: {
      code: 'DOWNSTREAM_SERVICE_ERROR',
      serviceName: subschema.name,
    },
  });
}

/**
 * Mutation serial parity: after a root completed as null, skip later nodes when
 * the root field is non-null (Fetch + root Island). Includes completed null
 * without downstream errors (nullable subgraph field under NonNull gateway).
 * Missing keys (root not written yet) must not abort.
 */
export function maybeAbortMutationAfterNullifiedRoot(
  ctx: BackboneExecutionContext,
  responseKey: string,
  fieldName: string,
): void {
  if (ctx.operation.operation !== 'mutation') {
    return;
  }
  // Present-and-null only. `key in data` distinguishes completed null from
  // an unwritten root (undefined), which must not stop later mutation roots.
  if (!(responseKey in ctx.data) || ctx.data[responseKey] != null) {
    return;
  }
  const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
  const fieldDef = rootType.getFields()[fieldName];
  if (fieldDef && !isNullableType(fieldDef.type)) {
    ctx.abortRemainingNodes = true;
  }
}

/**
 * When an entity merge returns/throws Error, stamp one GraphQLError per requested
 * leaf at `[...flattenPath, leaf]` - classic mergeFields puts the Error on each
 * response key so resolveExternalValue can surface it at the right path.
 *
 * Plain formatted error objects from custom executors (message + optional
 * extensions, not necessarily `instanceof GraphQLError`) keep their message and
 * extensions. When `runtimeTypeName` is set, typed inline fragments that do not
 * apply to that runtime are skipped (same as contextual batch remapping).
 */
export function pushMergeFailureErrors(
  ctx: BackboneExecutionContext,
  err: unknown,
  flattenPath: PathSegment[],
  selectionSet: SelectionSetNode,
  runtimeTypeName?: string,
  leafSelection?: readonly StitchLeafKeyNode[],
): void {
  const leaves =
    leafSelection != null
      ? leafKeysFromSelection(leafSelection, ctx.schema, runtimeTypeName, ctx)
      : [];

  let message: string;
  let originalError: Error | undefined;
  let nodes: GraphQLError['nodes'];
  let source: GraphQLError['source'];
  let positions: GraphQLError['positions'];
  let extensions: GraphQLError['extensions'] | undefined;

  if (err instanceof GraphQLError || isGraphQLErrorLike(err)) {
    const gqlErr = err as GraphQLError;
    message = gqlErr.message;
    originalError = gqlErr instanceof Error ? gqlErr : undefined;
    nodes = gqlErr.nodes;
    source = gqlErr.source;
    positions = gqlErr.positions;
    extensions = gqlErr.extensions;
  } else if (err instanceof Error) {
    // Before the plain-object `{ message }` branch: Error also has a string
    // message, and consumers need originalError / stack preserved.
    message = err.message;
    originalError = err;
  } else if (
    typeof err === 'object' &&
    err != null &&
    typeof (err as { message?: unknown }).message === 'string'
  ) {
    // Custom executors may return GraphQLFormattedError-shaped plain objects.
    const formatted = err as {
      message: string;
      extensions?: GraphQLError['extensions'];
    };
    message = formatted.message;
    extensions = formatted.extensions;
  } else {
    message = String(err);
  }

  if (leaves.length) {
    for (const leaf of leaves) {
      ctx.errors.push(
        new GraphQLError(message, {
          originalError,
          // Keep subgraph locations/nodes (proxies errors on object).
          nodes,
          source,
          positions,
          path: [...flattenPath, leaf],
          extensions,
        }),
      );
    }
    return;
  }
  // No applicable leaves after runtime filtering (e.g. StubMajor under a node
  // that only selected other union members). Stamp on the entity path itself -
  // do not append flattenPath[-1], which would duplicate the last segment into
  // an invalid path like ['student', 'major', 'major'].
  ctx.errors.push(
    new GraphQLError(message, {
      originalError,
      nodes,
      source,
      positions,
      path: [...flattenPath],
      extensions,
    }),
  );
}

/**
 * {@link pushMergeFailureErrors} for the result of a merge resolver. A failed
 * entity can carry several subgraph errors in one `AggregateError`, and each
 * error can name the field that it belongs to.
 */
export function pushMergeResolverErrors(
  ctx: BackboneExecutionContext,
  err: unknown,
  flattenPath: PathSegment[],
  selectionSet: SelectionSetNode,
  runtimeTypeName?: string,
  leafSelection?: readonly StitchLeafKeyNode[],
): void {
  const errors: unknown[] = err instanceof AggregateError && err.errors.length ? err.errors : [err];
  const leaves = leafKeysFromSelection(leafSelection, ctx.schema, runtimeTypeName, ctx);
  for (const error of errors) {
    // `relocatedError` and `batchDelegateToSchema` keep the longer path of the
    // subgraph error on the original error.
    let source: any = error;
    while (source != null && !leaves.includes(source.path?.[1])) {
      source = source.originalError;
    }
    if (source != null) {
      ctx.errors.push(
        relocatedError(error as GraphQLError, [...flattenPath, ...source.path.slice(1)]),
      );
    } else {
      pushMergeFailureErrors(ctx, error, flattenPath, selectionSet, runtimeTypeName, leafSelection);
    }
  }
}

export function formatSubschemaLabel(subschema: Subschema | undefined, fallback: string): string {
  const name = subschema?.name;
  if (name) {
    return `subschema "${name}"`;
  }
  return fallback;
}

export function printPathAsQuerySelection(path: ReadonlyArray<string | number>): string {
  const fields = path.filter((segment): segment is string => typeof segment === 'string');
  if (fields.length === 0) {
    return '{\n}';
  }
  const lines: string[] = ['{'];
  for (let i = 0; i < fields.length; i++) {
    const pad = '  '.repeat(i + 1);
    if (i === fields.length - 1) {
      lines.push(`${pad}${fields[i]}`);
    } else {
      lines.push(`${pad}${fields[i]} {`);
    }
  }
  for (let i = fields.length - 1; i >= 1; i--) {
    lines.push(`${'  '.repeat(i)}}`);
  }
  lines.push('}');
  return lines.join('\n');
}

export function buildSatisfiabilityErrorMessage(args: {
  path: ReadonlyArray<string | number>;
  parentTypeName: string;
  fieldName: string;
  sourceSubschema: Subschema | undefined;
  targetSubschema: Subschema;
  keyFields: readonly string[];
}): string {
  const { path, parentTypeName, fieldName, sourceSubschema, targetSubschema, keyFields } = args;
  const qualifiedField = `${parentTypeName}.${fieldName}`;
  const selection = printPathAsQuerySelection(path);
  const sourceLabel = formatSubschemaLabel(sourceSubschema, 'the current subschema');
  const targetLabel = formatSubschemaLabel(targetSubschema, 'another subschema');
  const keyFieldText = keyFields.length ? `{ ${keyFields.join(' ')} }` : `{ }`;
  const reasons = [
    `- cannot find field "${qualifiedField}".`,
    `- cannot move to ${targetLabel} using key fields ${keyFieldText} of "${parentTypeName}"; the key field(s) cannot be resolved from ${sourceLabel}.`,
  ];
  return (
    `The following field cannot be satisfied by the subschemas:\n` +
    `${selection}\n` +
    `because:\n` +
    `- from ${sourceLabel}:\n` +
    reasons.map(reason => `  ${reason}`).join('\n')
  );
}

/**
 * Unresolvable leftover merge: emit SATISFIABILITY_ERROR per leaf and skip the node.
 * Returns true when the parent cannot satisfy the target's merge keys.
 */
export function emitSatisfiabilityIfUnresolvable(
  ctx: BackboneExecutionContext,
  parent: Record<string, any>,
  nodeSubschema: Subschema,
  entityTypeName: string,
  selectionSet: SelectionSetNode,
  flattenPath: PathSegment[],
  mergedTypeInfo: NonNullable<StitchingInfo['mergedTypes'][string]>,
  leafSelection?: readonly StitchLeafKeyNode[],
  keyFields?: readonly string[],
): boolean {
  if (keyFields == null || keyFields.length === 0 || parentHasMergeKeys(parent, keyFields)) {
    return false;
  }
  const sourceSubschema =
    ((parent as any)[OBJECT_SUBSCHEMA_SYMBOL] as Subschema | undefined) ?? undefined;
  // Attribute to client fields only — skip injected merge-key leaves (`email`
  // for a `bio` node) so the path is `['user','bio']` not `['user','email']`.
  const allLeaves =
    leafSelection != null ? leafKeysFromSelection(leafSelection, undefined, undefined, ctx) : [];
  const clientLeaves = allLeaves.filter(
    k => !keyFields.includes(k) && stitchKeyFieldNameFromAlias(k) == null,
  );
  const targets = clientLeaves.length ? clientLeaves : allLeaves;
  for (const leaf of targets) {
    const path = [...flattenPath, leaf];
    ctx.errors.push(
      new GraphQLError(
        buildSatisfiabilityErrorMessage({
          path: toClientPath(path, ctx.clientResponseKeys),
          parentTypeName: entityTypeName,
          fieldName: ctx.clientResponseKeys?.get(leaf) ?? leaf,
          sourceSubschema,
          targetSubschema: nodeSubschema,
          keyFields,
        }),
        {
          path,
          extensions: { code: 'SATISFIABILITY_ERROR' },
        },
      ),
    );
  }
  return true;
}

/** Local Island resolver throw -> GraphQLError on the field path (no serviceName). */
export function errorFromIslandThrow(
  err: unknown,
  path: string | ReadonlyArray<string | number>,
  fieldNode?: FieldNode,
): GraphQLError {
  const isRootString = typeof path === 'string';
  const errorPath = isRootString ? [path] : [...path];
  if (err instanceof GraphQLError || isGraphQLErrorLike(err)) {
    const gqlErr = err as GraphQLError;
    const resolvedPath = isRootString
      ? gqlErr.path?.length
        ? gqlErr.path
        : errorPath
      : [...errorPath, ...errorPathSuffixUnder(gqlErr.path, errorPath)];
    return new GraphQLError(gqlErr.message, {
      originalError: gqlErr instanceof Error ? gqlErr : undefined,
      nodes: gqlErr.nodes?.length ? gqlErr.nodes : fieldNode ? [fieldNode] : undefined,
      source: gqlErr.source,
      positions: gqlErr.positions,
      path: resolvedPath,
      extensions: gqlErr.extensions,
    });
  }
  return new GraphQLError(err instanceof Error ? err.message : String(err), {
    originalError: err instanceof Error ? err : undefined,
    nodes: fieldNode ? [fieldNode] : undefined,
    path: errorPath,
  });
}
