import type { GraphQLError } from 'graphql';
import { UNPATHED_ERRORS_SYMBOL } from '@graphql-tools/delegate';
import { relocatedError, type ExecutionResult } from '@graphql-tools/utils';
import type { BackboneExecutionContext } from '../types.js';

type Path = ReadonlyArray<string | number>;

/** Requested fields that an error without a usable path can belong to. */
const errorSites = new WeakMap<GraphQLError, readonly Path[]>();

/**
 * graphql-js reports an error only by failing a field, so the root proxies need
 * a field for each error. The direct executor returns errors as they are.
 */
export function rememberErrorSites(
  ctx: BackboneExecutionContext,
  error: GraphQLError,
  sites: () => readonly Path[],
): void {
  if (!ctx.wireFinalResult) {
    errorSites.set(error, sites());
  }
}

/** Drop the remembered fields that the client did not select. */
export function keepErrorSites(
  errors: readonly Error[],
  isSelected: (site: Path) => boolean,
): void {
  for (const error of errors as readonly GraphQLError[]) {
    const sites = errorSites.get(error);
    if (sites != null) {
      errorSites.set(error, sites.filter(isSelected));
    }
  }
}

/**
 * Report the errors that a merge resolver left on a fetched entity because they
 * have no path. Entities of one batch share them, so each is pushed only once.
 */
export function pushUnlocatedEntityErrors(
  ctx: BackboneExecutionContext,
  entity: Record<string | symbol, any>,
  sites: () => readonly Path[],
): void {
  for (const error of (entity[UNPATHED_ERRORS_SYMBOL] ?? []) as GraphQLError[]) {
    if (error.path?.length) {
      continue;
    }
    if (ctx.errors.includes(error)) {
      const known = errorSites.get(error) ?? [];
      rememberErrorSites(ctx, error, () => [...known, ...sites()]);
    } else {
      rememberErrorSites(ctx, error, sites);
      ctx.errors.push(error);
    }
  }
}

/** First null at or below `path` that no other error took. */
function freeNullPath(data: any, path: Path, taken: ReadonlySet<string>): Path | undefined {
  let value = data;
  for (const segment of path) {
    value = value?.[segment];
  }
  return freeNullPathBelow(value, path, taken, new Set());
}

function freeNullPathBelow(
  value: any,
  path: Path,
  taken: ReadonlySet<string>,
  ancestors: Set<object>,
): Path | undefined {
  if (value == null) {
    return taken.has(path.join('.')) ? undefined : path;
  }
  if (typeof value !== 'object' || ancestors.has(value)) {
    return undefined;
  }
  ancestors.add(value);
  for (const key of Object.keys(value)) {
    const childPath = [...path, Array.isArray(value) ? Number(key) : key] as Path;
    const found = freeNullPathBelow(value[key], childPath, taken, ancestors);
    if (found != null) {
      return found;
    }
  }
  ancestors.delete(value);
  return undefined;
}

/**
 * Give each remembered error the path of a null field that its request left
 * behind, one field per error, so that the error is reported once.
 */
export function locateUnlocatedErrors(result: ExecutionResult | null): ExecutionResult | null {
  if (!result?.errors?.some(error => errorSites.has(error))) {
    return result;
  }
  const { data } = result;
  const taken = new Set(result.errors.map(error => error.path?.join('.') ?? ''));
  const errors = result.errors.map(error => {
    // A path that already starts at a client field needs no other place.
    if (error.path?.length && data != null && Object.hasOwn(data, error.path[0]!)) {
      return error;
    }
    for (const site of errorSites.get(error) ?? []) {
      const path = freeNullPath(data, site, taken);
      if (path != null) {
        taken.add(path.join('.'));
        return relocatedError(error, path);
      }
    }
    return error;
  });
  return { ...result, errors };
}
