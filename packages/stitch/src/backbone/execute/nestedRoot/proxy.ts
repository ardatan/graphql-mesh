import { responsePathAsArray, type DocumentNode, type GraphQLResolveInfo } from 'graphql';
import { UNPATHED_ERRORS_SYMBOL } from '@graphql-tools/delegate';
import {
  getOperationASTFromRequest,
  type ExecutionRequest,
  type ExecutionResult,
} from '@graphql-tools/utils';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { getStitchingInfo } from '../../../getStitchingInfo.js';
import { BackboneStatus, getBackboneStatus } from '../../backboneStatus.js';
import { executor, getCachedPlan } from '../../executor.js';
import { isLocalField } from '../../localFields.js';
import type { QueryPlan } from '../../types.js';
import { mergeRootValues } from '../mergeResults.js';
import { findNestedRoots } from './locate.js';
import { prefixErrorPaths } from './merge.js';

export function getProxyPlan(
  info: GraphQLResolveInfo,
  context: any,
  document: DocumentNode,
): QueryPlan | undefined {
  const request: ExecutionRequest = {
    document,
    context,
    operationName: info.operation.name?.value,
  };
  const operation = getOperationASTFromRequest(request);
  return operation != null ? getCachedPlan(info.schema, request, operation) : undefined;
}

/** Errors that the plan left on objects of its result also need the nested path. */
function prefixObjectErrors(
  value: any,
  prefix: ReadonlyArray<string | number>,
  seen: Set<object>,
): void {
  if (value == null || typeof value !== 'object' || seen.has(value)) {
    return;
  }
  seen.add(value);
  const errors = value[UNPATHED_ERRORS_SYMBOL];
  if (Array.isArray(errors) && errors.length) {
    value[UNPATHED_ERRORS_SYMBOL] = prefixErrorPaths(errors, prefix);
  }
  for (const child of Object.values(value)) {
    prefixObjectErrors(child, prefix, seen);
  }
}

function runsResolver(plan: QueryPlan | undefined, responseKey: string | number): boolean {
  const execution = plan?.plan;
  if (execution == null) {
    return true;
  }
  const executions = execution.branches
    ? [execution.branches.ifPlan, execution.branches.elsePlan]
    : [execution];
  return executions.some(({ nodes }) =>
    nodes.some(
      node =>
        node.kind === 'Island' &&
        !node.flattenPaths?.length &&
        (node.fieldNode.alias?.value ?? node.fieldNode.name.value) === responseKey,
    ),
  );
}

/** Siblings below the same parent share its `Path` object. */
const nestedRootResults = new WeakMap<object, Map<DocumentNode, MaybePromise<ExecutionResult>>>();

/**
 * Loads a field of a `Query` below another field when the plan moved it to an
 * operation of its own. The plan of the parent already loaded every other field.
 */
export function resolveNestedRootField(
  context: any,
  info: GraphQLResolveInfo,
  document: DocumentNode,
  applyResult: (result: ExecutionResult, depth: number) => unknown,
  toValue: (value: unknown, result: ExecutionResult) => unknown,
): (() => MaybePromise<unknown>) | undefined {
  if (getBackboneStatus(context) === BackboneStatus.EXECUTING) {
    return undefined;
  }
  const getPlan = (candidate: DocumentNode) => getProxyPlan(info, context, candidate);
  const parentPath = info.path.prev!;
  const path = responsePathAsArray(info.path);
  const located = findNestedRoots(
    getPlan,
    document,
    path.filter(key => typeof key === 'string'),
    info.fieldNodes,
  );
  if (!located.length) {
    return undefined;
  }
  // A gateway resolver runs here, so that it gets the object that the parent field returned.
  if (
    isLocalField(
      getStitchingInfo(info.schema)?.localFields,
      info.parentType.name,
      info.fieldName,
    ) &&
    located.some(nested => runsResolver(getPlan(nested), info.path.key))
  ) {
    return undefined;
  }
  const prefix = path.slice(0, -1);
  const load = (nested: DocumentNode) => {
    let results = nestedRootResults.get(parentPath);
    if (results == null) {
      results = new Map();
      nestedRootResults.set(parentPath, results);
    }
    let result = results.get(nested);
    if (result == null) {
      result = handleMaybePromise(
        () =>
          executor(
            {
              document: nested,
              context,
              rootValue: info.rootValue,
              operationName: info.operation.name?.value,
              variables: context?.params?.variables,
              info,
              signal: typeof info.getAbortSignal === 'function' ? info.getAbortSignal() : undefined,
            },
            info.schema,
            true,
          ) as MaybePromise<ExecutionResult>,
        ({ data, errors }) => {
          if (errors?.length) {
            prefixObjectErrors(data, prefix, new Set());
          }
          return { data, errors: prefixErrorPaths(errors, prefix) };
        },
      );
      results.set(nested, result);
    }
    return result;
  };
  const loadFrom = (index: number, value: unknown): MaybePromise<unknown> =>
    handleMaybePromise(
      () => load(located[index]!),
      result => {
        const merged = mergeRootValues(value, applyResult(result, prefix.length));
        return index + 1 === located.length ? toValue(merged, result) : loadFrom(index + 1, merged);
      },
    );
  return () => loadFrom(0, undefined);
}
