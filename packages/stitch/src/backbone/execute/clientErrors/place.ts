import type { GraphQLError } from 'graphql';
import { UNPATHED_ERRORS_SYMBOL } from '@graphql-tools/delegate';
import { relocatedError } from '@graphql-tools/utils';
import type { BackboneExecutionContext } from '../../types.js';
import { collectEntitiesAtPathWithPaths } from '../entitiesAtPath.js';
import { leafKeysFromSelection } from '../leafKeys.js';
import { keepErrorSites } from '../unlocatedErrors.js';
import { findFailedDependency } from './failedDependencies.js';
import { PlacedErrors } from './placedErrors.js';
import {
  locatePath,
  readClientField,
  type ClientObject,
  type LocatedPath,
  type ResponsePath,
} from './selection.js';

type HiddenError = { error: GraphQLError; path: ResponsePath; located: LocatedPath };

function startsWith(path: ResponsePath, prefix: ResponsePath): boolean {
  return prefix.length <= path.length && prefix.every((segment, i) => segment === path[i]);
}

/** Selected non-null field that is null, which makes the whole object null. */
function brokenField(object: ClientObject): string | undefined {
  for (const [responseKey, field] of object.fields) {
    if (
      field.meta.isNonNull &&
      field.fieldName !== '__typename' &&
      readClientField(object.value, field) == null
    ) {
      return responseKey;
    }
  }
  return undefined;
}

/**
 * Selected fields that are missing below a field that failed but still has a
 * value, because another fetch loaded a part of the same object.
 */
function missingFieldsBelow(
  ctx: BackboneExecutionContext,
  data: Record<string, any>,
  path: ResponsePath,
): ResponsePath[] {
  const { objects } = locatePath(ctx, ctx.wireProjection!.projection.root, data, [...path, '']);
  const object = objects.at(-1);
  if (object?.path.length !== path.length || Array.isArray(object.value)) {
    return [];
  }
  const missing = [...object.fields].filter(
    ([, field]) =>
      field.fieldName !== '__typename' && readClientField(object.value, field) === undefined,
  );
  return visibleNulls(objects, new Set(missing.map(([responseKey]) => responseKey)));
}

/** Selected null fields among `candidates` that stay visible in the response. */
function visibleNulls(
  objects: readonly ClientObject[],
  candidates: ReadonlySet<string>,
): ResponsePath[] {
  const object = objects.at(-1)!;
  if (objects.slice(0, -1).some(ancestor => brokenField(ancestor) != null)) {
    return [];
  }
  const broken = brokenField(object);
  const keys = broken == null ? [...object.fields.keys()] : [broken];
  return keys
    .filter(
      key => candidates.has(key) && readClientField(object.value, object.fields.get(key)!) == null,
    )
    .map(key => [...object.path, key]);
}

/** Part of the path below `object` up to the first null, without list indexes. */
function failedFieldPath(object: ClientObject, path: ResponsePath): string[] {
  const names: string[] = [];
  let value: any = object.value;
  for (const segment of path.slice(object.path.length)) {
    if (typeof segment === 'string') {
      names.push(segment);
    }
    value = value[segment];
    if (value == null) {
      break;
    }
  }
  return names;
}

/**
 * Null fields that get their value in a way the plan cannot link to single
 * fields: `@resolveTo` templates and `@fromContext` arguments.
 */
function unlinkedNulls(
  ctx: BackboneExecutionContext,
  data: Record<string, any>,
  objectPath: ResponsePath,
): ResponsePath[] {
  const paths: ResponsePath[] = [];
  for (const node of ctx.planNodes ?? []) {
    if (node.kind === 'Island') {
      continue;
    }
    const resolveTo = node.kind === 'Fetch' ? node.resolveToWrite : node.resolveToBatch;
    for (const target of node.kind === 'Fetch' ? [node] : node.aliases) {
      if (resolveTo == null && !target.contextArguments?.length) {
        continue;
      }
      for (const flattenPath of target.flattenPaths ?? []) {
        for (const { entity, gatewayPath } of collectEntitiesAtPathWithPaths(
          data,
          flattenPath,
          [],
          false,
        )) {
          if (!startsWith(gatewayPath, objectPath)) {
            continue;
          }
          const keys = resolveTo
            ? [resolveTo.responseKey]
            : leafKeysFromSelection(target.leafKeySelection, ctx.schema, entity.__typename);
          const { objects } = locatePath(ctx, ctx.wireProjection!.projection.root, data, [
            ...gatewayPath,
            keys[0] ?? '',
          ]);
          if (objects.at(-1)?.value === entity) {
            paths.push(...visibleNulls(objects, new Set(keys)));
          }
        }
      }
    }
  }
  return paths;
}

const errorKey = ({ message }: Error, path: ResponsePath = []) => `${path.join('.')}\0${message}`;

/**
 * Root fetches leave their errors on the objects too, and the root proxies
 * report them from there.
 */
function forgetErrors(value: any, hiddenKeys: ReadonlySet<string>, depth = 0): void {
  if (value == null || typeof value !== 'object') {
    return;
  }
  if (Array.isArray(value) || depth === 0) {
    Object.values(value).forEach(item => forgetErrors(item, hiddenKeys, depth + 1));
    return;
  }
  const errors: GraphQLError[] | undefined = value[UNPATHED_ERRORS_SYMBOL];
  if (errors?.length) {
    value[UNPATHED_ERRORS_SYMBOL] = errors.filter(
      error => !hiddenKeys.has(errorKey(error, error.path)),
    );
  }
}

/**
 * Keep every error on a path that the client selected. One entity fetch can
 * serve several places with different selections, and Mesh adds keys and
 * required fields of its own, so subgraph errors can name fields that the
 * client does not have. Such an error moves to the client field that is null
 * because of it. It is dropped when it changed nothing in the response.
 */
export function placeErrorsOnClientFields(
  ctx: BackboneExecutionContext,
  data: Record<string, any>,
): Error[] {
  const root = ctx.wireProjection?.projection.root;
  if (root == null) {
    return ctx.errors;
  }
  const placed = new PlacedErrors();
  const hidden: HiddenError[] = [];
  // Failed fields that still have a value, because another fetch loaded them.
  // `execute` can report an error only at a null, so these have to move.
  const recovered: HiddenError[] = [];
  for (const error of ctx.errors as GraphQLError[]) {
    const { path } = error;
    if (!path?.length) {
      placed.add(error, false);
      continue;
    }
    const located = locatePath(ctx, root, data, path);
    const isNull = located.nullLength != null;
    if (located.selectedLength < path.length) {
      hidden.push({ error, path, located });
      continue;
    }
    if (isNull || ctx.wireFinalResult) {
      placed.add(error, true);
      continue;
    }
    const missing = missingFieldsBelow(ctx, data, path);
    if (missing.length) {
      missing.forEach(target => placed.add(relocatedError(error, target), true));
      continue;
    }
    placed.add(error, false);
    recovered.push({ error, path, located });
  }
  keepErrorSites(ctx.errors, site => {
    return locatePath(ctx, root, data, site).selectedLength === site.length;
  });
  if (!hidden.length && !recovered.length) {
    return placed.errors;
  }
  if (hidden.length && !ctx.wireFinalResult) {
    forgetErrors(data, new Set(hidden.map(({ error, path }) => errorKey(error, path))));
  }

  // Errors arrive in request order, which differs between the two executors.
  const byOrder = (a: HiddenError, b: HiddenError) =>
    errorKey(a.error, a.path) < errorKey(b.error, b.path) ? -1 : 1;

  const unlinked: HiddenError[] = [];
  const nested: HiddenError[] = [];
  const moved = new Set<Error>();
  for (const entry of [...hidden.sort(byOrder), ...recovered.sort(byOrder)]) {
    const { error, path, located } = entry;
    const { objects, nullLength } = located;
    let linked = nullLength != null;
    if (nullLength != null) {
      placed.report(error, path.slice(0, nullLength));
    }
    for (let i = objects.length - 1; i >= 0; i--) {
      const object = objects[i]!;
      const names = failedFieldPath(object, path);
      const { fieldName, affected, isEntity } = findFailedDependency(ctx, object, names);
      if (nullLength == null && !isEntity && i > 0 && i === objects.length - 1) {
        nested.push(entry);
      }
      const isSelected = placed.hasFailedField(object, fieldName, error);
      linked ||= isSelected || affected.size > 0;
      if (!isSelected) {
        for (const target of visibleNulls(objects.slice(0, i + 1), affected)) {
          if (placed.report(error, target)) {
            moved.add(error);
          }
        }
      }
    }
    if (!linked && located.selectedLength < path.length) {
      unlinked.push(entry);
    }
  }
  // The failure emptied the object, and another fetch filled in a part of it.
  for (const { error, located } of nested) {
    for (const target of missingFieldsBelow(ctx, data, located.objects.at(-1)!.path)) {
      placed.report(error, target);
    }
  }
  for (const { error, located } of unlinked) {
    for (const target of unlinkedNulls(ctx, data, located.objects.at(-1)?.path ?? [])) {
      placed.report(error, target);
    }
  }
  return placed.errors.filter(error => !moved.has(error));
}
