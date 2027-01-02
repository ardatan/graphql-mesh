import type { GraphQLError } from 'graphql';
import { toClientPath, UNPATHED_ERRORS_SYMBOL } from '@graphql-tools/delegate';
import { relocatedError, type ExecutionResult } from '@graphql-tools/utils';
import type { BackboneExecutionContext } from '../types.js';

type Path = ReadonlyArray<string | number>;

/** Sites of one execution. Concurrent executions must not share this map. */
const sitesByExecution = new WeakMap<
  BackboneExecutionContext,
  WeakMap<GraphQLError, readonly Path[]>
>();
/** The same map, keyed by the result that the root proxies finalize. */
const sitesByResult = new WeakMap<object, WeakMap<GraphQLError, readonly Path[]>>();

function sitesOf(ctx: BackboneExecutionContext): WeakMap<GraphQLError, readonly Path[]> {
  let sites = sitesByExecution.get(ctx);
  if (sites == null) {
    sites = new WeakMap();
    sitesByExecution.set(ctx, sites);
  }
  return sites;
}

function clientSites(ctx: BackboneExecutionContext, sites: () => readonly Path[]): Path[] {
  return sites().map(path => toClientPath(path, ctx.clientResponseKeys));
}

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
    sitesOf(ctx).set(error, clientSites(ctx, sites));
  }
}

/** Keep this execution's sites with the result the root proxies receive. */
export function publishErrorSites(
  ctx: BackboneExecutionContext,
  result: ExecutionResult | null,
): ExecutionResult | null {
  const sites = sitesByExecution.get(ctx);
  if (result != null && sites != null) {
    sitesByResult.set(result, sites);
  }
  return result;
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
      if (!ctx.wireFinalResult) {
        const known = sitesOf(ctx).get(error) ?? [];
        sitesOf(ctx).set(error, [...known, ...clientSites(ctx, sites)]);
      }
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
  const errorSites = result == null ? undefined : sitesByResult.get(result);
  if (errorSites == null || !result?.errors?.some(error => errorSites.has(error))) {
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
