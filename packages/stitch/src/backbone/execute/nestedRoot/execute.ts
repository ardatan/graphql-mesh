import { isAsyncIterable, type ExecutionRequest, type ExecutionResult } from '@graphql-tools/utils';
import {
  handleMaybePromise,
  mapAsyncIterator,
  type MaybePromise,
} from '@whatwg-node/promise-helpers';
import type { NestedRootOperation, NestedRoots, QueryPlan } from '../../types.js';
import { awaitMaybePromises } from '../executors.js';
import { defineDataProperty } from '../hydrateEventPayload.js';
import {
  addNestedFields,
  nullNearestNullable,
  prefixErrorPaths,
  takeMarkedPositions,
  type Data,
  type NestedPosition,
} from './merge.js';

type MaybeStream = MaybePromise<ExecutionResult | AsyncIterable<ExecutionResult>>;
type RunRequest = (request: ExecutionRequest) => MaybeStream;

function addNestedRoots(
  result: ExecutionResult,
  { operations }: NestedRoots,
  request: ExecutionRequest,
  run: RunRequest,
): MaybePromise<ExecutionResult> {
  const data = result.data as Data | null | undefined;
  if (data == null) {
    return result;
  }
  const loaded: Array<{
    operation: NestedRootOperation;
    positions: NestedPosition[];
    result?: ExecutionResult;
  }> = [];
  for (const operation of operations) {
    const positions = takeMarkedPositions(data, operation);
    if (positions.length) {
      loaded.push({ operation, positions });
    }
  }
  if (!loaded.length) {
    return result;
  }
  return handleMaybePromise(
    () =>
      awaitMaybePromises(
        loaded.map(entry =>
          handleMaybePromise(
            () =>
              run({
                ...request,
                document: entry.operation.document,
                operationType: undefined,
                extensions: undefined,
              }),
            nested => {
              entry.result = nested as ExecutionResult;
            },
          ),
        ),
      ),
    () => {
      // An invalid variable fails the request, wherever the variable is used.
      const requestError = loaded.find(
        ({ result: nested }) =>
          nested?.data === undefined && nested?.errors?.every(error => error.path == null),
      );
      if (requestError != null) {
        return { errors: requestError.result!.errors };
      }
      const errors = [...(result.errors ?? [])];
      let nullData = false;
      for (const { operation, positions, result: nested } of loaded) {
        positions.forEach(({ query, path }, index) => {
          errors.push(...(prefixErrorPaths(nested?.errors, path) ?? []));
          if (nested?.data == null) {
            nullData ||= !nullNearestNullable(data, path, operation.types);
            return;
          }
          addNestedFields(query, nested.data, operation.order, index > 0);
        });
      }
      return {
        ...result,
        data: nullData ? null : data,
        ...(errors.length ? { errors } : {}),
      };
    },
  );
}

/**
 * Runs the operation without the moved fields, then one root operation for each
 * group of nested `Query` objects in its result.
 */
export function executeNestedRoots(
  nestedRoots: NestedRoots,
  request: ExecutionRequest,
  runMain: RunRequest,
  run: RunRequest,
): MaybeStream {
  return handleMaybePromise(
    () => runMain({ ...request, document: nestedRoots.document }),
    (result): MaybeStream =>
      isAsyncIterable(result)
        ? mapAsyncIterator(result, event => addNestedRoots(event, nestedRoots, request, run))
        : addNestedRoots(result, nestedRoots, request, run),
  );
}

/** Finishes each mutation field, with its nested `Query`, before the next one starts. */
export function executeSerialOperations(
  operations: NonNullable<QueryPlan['serialOperations']>,
  request: ExecutionRequest,
  run: RunRequest,
): MaybePromise<ExecutionResult> {
  const data: Data = {};
  const errors: NonNullable<ExecutionResult['errors']>[number][] = [];
  const runFrom = (index: number): MaybePromise<ExecutionResult> => {
    const operation = operations[index];
    if (operation == null) {
      return errors.length ? { data, errors } : { data };
    }
    return handleMaybePromise(
      () => run({ ...request, document: operation.document }) as MaybePromise<ExecutionResult>,
      result => {
        errors.push(...(result.errors ?? []));
        if (result.data == null) {
          return 'data' in result ? { data: null, errors } : { errors };
        }
        for (const [key, value] of Object.entries(result.data)) {
          defineDataProperty(data, key, value);
        }
        return runFrom(index + 1);
      },
    );
  };
  return runFrom(0);
}
