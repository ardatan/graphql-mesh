import {
  GraphQLError,
  isInterfaceType,
  isObjectType,
  OperationTypeNode,
  type FieldNode,
  type GraphQLNamedType,
} from 'graphql';
import { stableBatchArgsIdentity } from '@graphql-mesh/json-selection';
import { getDefinedRootType } from '@graphql-tools/utils';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { toClientPath } from '../../../clientResponseKeys.js';
import {
  applyResolveToJsonSelection,
  resolveToJsonSourceArgsUsesBatch,
} from '../../../plan/resolveTo/jsonSelection/index.js';
import type { BackboneExecutionContext } from '../../../types.js';
import { deepSetPath } from '../../batchFetchNode.js';
import { executeDelegatedDocument } from '../../delegateDocument.js';
import {
  errorFromFetchThrow,
  isGraphQLErrorLike,
  maybeAbortMutationAfterNullifiedRoot,
  responsePathFromSegments,
} from '../../errors.js';
import { resolveToNodeReturnType } from '../write.js';
import { clonePlainBatchArgs, jsonBatchParentIdentity } from './identity.js';
import { mapResolveToBatchResults } from './mapResults.js';
import type { BatchArgGroup, ResolveToBatchNode, ResolveToBatchParent } from './types.js';

export type RunResolveToBatchGroupArgs = {
  group: BatchArgGroup;
  node: ResolveToBatchNode;
  ctx: BackboneExecutionContext;
  parentsWithPaths: ResolveToBatchParent[];
  responseKey: string;
  keyField: string | undefined;
  keysArg: string | undefined;
  valueKeyField: string | undefined;
  listReturnType: boolean | undefined;
  resultPath: string | undefined;
  resultSelection: string | undefined;
  sourceField: FieldNode;
  sourceOperation: OperationTypeNode | undefined;
  sourceArgsJsonSelection: string | undefined;
  fieldArgs: Record<string, any>;
  declaringType: GraphQLNamedType | undefined | null;
  assignResolveToField: (parent: Record<string, any>, fieldValue: any) => void;
};

export function runResolveToBatchGroup({
  group,
  node,
  ctx,
  parentsWithPaths,
  responseKey,
  keyField,
  keysArg,
  valueKeyField,
  listReturnType,
  resultPath,
  resultSelection,
  sourceField,
  sourceOperation,
  sourceArgsJsonSelection,
  fieldArgs,
  declaringType,
  assignResolveToField,
}: RunResolveToBatchGroupArgs): MaybePromise<void> {
  const { keys, parentIndices, parentKeyIndex, extraArgs } = group;
  // Clone so nested keysArg writes cannot mutate the group's shared extraArgs.
  // Avoid JSON round-trip so BigInt / Date / custom scalar values survive.
  const args: Record<string, any> = Object.keys(extraArgs).length
    ? (clonePlainBatchArgs(extraArgs) as Record<string, any>)
    : {};
  // `$batch` selections are evaluated once per group with the packed parents.
  // Non-`$batch` JSON sourceArgs were already folded into extraArgs at group time.
  if (
    sourceArgsJsonSelection?.trim() &&
    resolveToJsonSourceArgsUsesBatch(sourceArgsJsonSelection)
  ) {
    const batchParents: Record<string, any>[] = [];
    const seenBatch = new Set<string>();
    for (let gi = 0; gi < parentIndices.length; gi++) {
      if (parentKeyIndex[gi]! < 0) {
        continue;
      }
      const parentIdx = parentIndices[gi]!;
      const { parent, gatewayPaths } = parentsWithPaths[parentIdx]!;
      const isRootParent = parent === ctx.data && gatewayPaths.every(p => p.length === 0);
      const keySource: Record<string, any> = isRootParent
        ? ctx.rootValue != null && typeof ctx.rootValue === 'object'
          ? (ctx.rootValue as Record<string, any>)
          : Object.create(null)
        : parent;
      const dedupeKey = stableBatchArgsIdentity(
        jsonBatchParentIdentity(keySource, keyField, sourceArgsJsonSelection),
      );
      if (seenBatch.has(dedupeKey)) {
        continue;
      }
      seenBatch.add(dedupeKey);
      batchParents.push(keySource);
    }
    const firstParentIdx =
      parentIndices.find((_, gi) => parentKeyIndex[gi]! >= 0) ?? parentIndices[0]!;
    const { parent: firstParent, gatewayPaths: firstPaths } = parentsWithPaths[firstParentIdx]!;
    const isRootParent = firstParent === ctx.data && firstPaths.every(p => p.length === 0);
    const firstKeySource: Record<string, any> = isRootParent
      ? ctx.rootValue != null && typeof ctx.rootValue === 'object'
        ? (ctx.rootValue as Record<string, any>)
        : Object.create(null)
      : firstParent;
    const mapped = applyResolveToJsonSelection(
      sourceArgsJsonSelection,
      {
        root: firstKeySource,
        args: fieldArgs,
        context: ctx.contextValue,
        env: typeof process !== 'undefined' ? process.env : {},
      },
      Object.create(null),
      batchParents,
    );
    if (mapped != null && typeof mapped === 'object' && !Array.isArray(mapped)) {
      // Clone so nested keysArg writes (e.g. input.ids) cannot mutate parent
      // objects returned by reference from JSONSelection (`input: $this.filter`).
      Object.assign(args, clonePlainBatchArgs(mapped));
    }
  }
  // Classic keysArg packing is independent of JSON arg mapping (e.g. locale
  // from `$context` plus `ids` from keyField). `$batch` nodes omit keysArg.
  if (keysArg) {
    deepSetPath(args, keysArg, keys);
  }

  const firstParentIdx = parentIndices[0]!;
  const firstPrimaryPath = parentsWithPaths[firstParentIdx]!.gatewayPaths[0] ?? [];
  const infoPath = responsePathFromSegments(
    toClientPath([...firstPrimaryPath, responseKey], ctx.clientResponseKeys),
  );
  const info = {
    schema: ctx.schema,
    parentType: getDefinedRootType(ctx.schema, ctx.operation.operation),
    fieldName: sourceField.name.value,
    fieldNodes: [sourceField],
    fragments: ctx.fragments,
    operation: ctx.operation,
    variableValues: ctx.variableValues,
    path: infoPath ?? { typename: undefined, key: responseKey, prev: undefined },
    rootValue: ctx.rootValue,
  };

  const clientFieldName = node.resolveToBatch?.clientFieldNode?.name.value ?? responseKey;
  const maybeAbortIfRootNull = (parent: Record<string, any>, written: any) => {
    if (parent === ctx.data && written == null) {
      maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, clientFieldName);
    }
  };

  const writeErrorToGroupParents = (value: unknown) => {
    for (let m = 0; m < parentIndices.length; m++) {
      if (parentKeyIndex[m]! < 0) {
        continue;
      }
      const { parent, gatewayPaths } = parentsWithPaths[parentIndices[m]!]!;
      const gqlErr = errorFromFetchThrow(value, node.subschema, responseKey, sourceField);
      for (const gatewayPath of gatewayPaths) {
        ctx.errors.push(
          new GraphQLError(gqlErr.message, {
            originalError: gqlErr.originalError ?? (value instanceof Error ? value : undefined),
            nodes: gqlErr.nodes,
            source: gqlErr.source,
            positions: gqlErr.positions,
            path: [...gatewayPath, responseKey],
            extensions: gqlErr.extensions,
          }),
        );
      }
      assignResolveToField(parent, null);
      maybeAbortIfRootNull(parent, null);
    }
  };

  const gatewayFieldType =
    declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))
      ? declaringType.getFields()[clientFieldName]?.type
      : undefined;

  const mapResultsToParents = (raw: any) => {
    mapResolveToBatchResults({
      raw,
      node,
      ctx,
      parentsWithPaths,
      parentIndices,
      parentKeyIndex,
      keys,
      responseKey,
      valueKeyField,
      listReturnType,
      resultPath,
      resultSelection,
      sourceArgsJsonSelection,
      sourceField,
      fieldArgs,
      gatewayFieldType,
      assignResolveToField,
      writeErrorToGroupParents,
      maybeAbortIfRootNull,
    });
  };

  const nodeOperation = sourceOperation ?? OperationTypeNode.QUERY;
  const nodeReturnType = resolveToNodeReturnType(
    node.subschema,
    nodeOperation,
    sourceField.name.value,
  );
  return handleMaybePromise(
    () =>
      node.delegatedDocument != null
        ? executeDelegatedDocument(
            node.delegatedDocument,
            node.subschema,
            args,
            ctx,
            info as any,
            nodeReturnType,
          )
        : Promise.reject(
            new Error('resolveTo batch node is missing a plan-time delegated document'),
          ),
    value => {
      if (value instanceof Error || isGraphQLErrorLike(value)) {
        writeErrorToGroupParents(value);
        return;
      }
      mapResultsToParents(value);
    },
    err => {
      writeErrorToGroupParents(err);
    },
  );
}
