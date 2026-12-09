import { GraphQLError, type FieldNode } from 'graphql';
import type { ExecutionResult } from '@graphql-tools/utils';
import { noteMissedNonNullField } from './paths.js';
import type { ProjectionWalkCtx } from './walkContext.js';

export function pushProjectionError(
  ctx: ProjectionWalkCtx,
  err: unknown,
  fieldNodes: FieldNode[],
  responsePath: ReadonlyArray<string | number> | null,
): void {
  if (!ctx.trackPaths || responsePath == null) {
    noteMissedNonNullField(ctx);
    return;
  }
  const result = ctx.result;
  if (result.errors == null) {
    (result as { errors?: GraphQLError[] }).errors = [];
  }
  const errors = result.errors as GraphQLError[];
  if (err instanceof GraphQLError) {
    errors.push(
      err.path?.length
        ? err
        : new GraphQLError(err.message, {
            nodes: err.nodes,
            path: responsePath.length ? [...responsePath] : undefined,
            originalError: err.originalError ?? err,
            extensions: err.extensions,
          }),
    );
  } else {
    errors.push(
      new GraphQLError(err instanceof Error ? err.message : String(err), {
        nodes: fieldNodes,
        path: responsePath.length ? [...responsePath] : undefined,
        originalError: err instanceof Error ? err : undefined,
      }),
    );
  }
}

/**
 * Push a GraphQL non-null violation when a selected non-null field is missing
 * or completed as null, unless an upstream error already covers this path.
 */
export function pushNonNullMissError(
  ctx: ProjectionWalkCtx,
  typeName: string,
  fieldName: string,
  fieldNodes: FieldNode[],
  responsePath: ReadonlyArray<string | number> | null,
): void {
  if (!ctx.trackPaths || responsePath == null) {
    noteMissedNonNullField(ctx);
    return;
  }
  const result = ctx.result;
  const explained = (result.errors ?? []).some(error => {
    const path = error.path;
    return (
      path != null &&
      path.length <= responsePath.length &&
      path.every((segment, i) => segment === responsePath[i])
    );
  });
  if (explained) {
    return;
  }
  if (result.errors == null) {
    (result as { errors?: GraphQLError[] }).errors = [];
  }
  (result.errors as GraphQLError[]).push(
    new GraphQLError(`Cannot return null for non-nullable field ${typeName}.${fieldName}.`, {
      nodes: fieldNodes,
      path: responsePath.length ? [...responsePath] : undefined,
    }),
  );
}
