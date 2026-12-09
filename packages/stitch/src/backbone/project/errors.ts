import { GraphQLError, type FieldNode } from 'graphql';
import type { ExecutionResult } from '@graphql-tools/utils';

export function pushProjectionError(
  result: ExecutionResult,
  err: unknown,
  fieldNodes: FieldNode[],
  responsePath: ReadonlyArray<string | number>,
): void {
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
