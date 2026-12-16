import type { ExecutionRequest } from '@graphql-tools/utils';

/**
 * Execution requests that a caller has registered as having no file uploads in their
 * variables. Used by HTTP executors to skip the upload scan. A WeakSet keyed by request
 * identity, so the mark is not a property that clone/spread/assign can drop or overwrite,
 * and no boolean value needs storing.
 */
const noFilesRequests = new WeakSet<ExecutionRequest>();

/**
 * Registers `request` as having no file uploads in its variables, and returns it. Call this
 * when the caller built the variables itself (for example entity `representations` from subgraph
 * JSON) and knows they cannot hold a file.
 */
export function markNoFiles<T extends ExecutionRequest>(request: T): T {
  noFilesRequests.add(request);
  return request;
}

/** Returns whether `request` was registered with {@link markNoFiles}. */
export function hasNoFiles(request: ExecutionRequest): boolean {
  return noFilesRequests.has(request);
}
