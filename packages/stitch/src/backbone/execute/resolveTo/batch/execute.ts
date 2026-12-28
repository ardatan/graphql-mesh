import { getArgumentValues, isInterfaceType, isObjectType, type GraphQLOutputType } from 'graphql';
import { stableBatchArgsIdentity } from '@graphql-mesh/json-selection';
import { asGetArgumentValuesVariables, getDefinedRootType } from '@graphql-tools/utils';
import { isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { toClientPath } from '../../../clientResponseKeys.js';
import {
  evaluateResolveToArgValue,
  templatesNeedFieldArgs,
} from '../../../plan/resolveTo/arg/index.js';
import {
  applyResolveToJsonSelection,
  resolveToJsonSelectionsNeedFieldArgs,
  resolveToJsonSourceArgsUsesBatch,
} from '../../../plan/resolveTo/jsonSelection/index.js';
import { isPlanResolvedField, markPlanResolvedField } from '../../../planResolvedFields.js';
import type { BackboneExecutionContext, QueryPlanNode } from '../../../types.js';
import { deepSetPath } from '../../batchFetchNode.js';
import { collectEntitiesWithAncestorsAtPath } from '../../entitiesAtPath.js';
import { maybeAbortMutationAfterNullifiedRoot, responsePathFromSegments } from '../../errors.js';
import { defineDataProperty } from '../../hydrateEventPayload.js';
import { parentMatchesIslandType } from '../../islandNode.js';
import { mergeRootValues } from '../../mergeResults.js';
import { parentAndAncestorsMatchTypeGuards } from '../../typeGuards.js';
import { ensureUsedVariableValues } from '../../variables.js';
import { clonePlainBatchArgs, deepGetPath, jsonBatchParentIdentity } from './identity.js';
import { runResolveToBatchGroup } from './runGroup.js';
import type { BatchArgGroup, ResolveToBatchParent } from './types.js';

/**
 * `@resolveTo` keysArg/keyField batch: one subgraph root-field call for all
 * parents, then write `responseKey` (optional valueKeyField / resultPath).
 */
export function executeResolveToBatchFetch(
  node: Extract<QueryPlanNode, { kind: 'BatchFetch' }>,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  const batch = node.resolveToBatch!;
  const {
    responseKey,
    keyField,
    keysArg,
    valueKeyField,
    listReturnType,
    resultPath,
    resultSelection,
    rootField: sourceField,
    operation: sourceOperation,
    additionalArgTemplates,
    additionalArgsJsonSelection,
    sourceArgsJsonSelection,
    parentTypeName,
  } = batch;
  const declaringTypeName = parentTypeName ?? node.aliases[0]?.entityTypeName;
  const declaringType = declaringTypeName ? ctx.schema.getType(declaringTypeName) : undefined;
  // One entry per unique parent; keep every gateway path so errors fan out
  // when the same object appears at multiple list indices (parity with resolveToWrite).
  const parentsWithPaths: ResolveToBatchParent[] = [];
  const byParent = new Map<Record<string, any>, number>();
  for (const alias of node.aliases) {
    for (const path of alias.flattenPaths) {
      for (const { entity: p, ancestors, gatewayPath } of collectEntitiesWithAncestorsAtPath(
        ctx.data,
        path,
      )) {
        if (p == null || typeof p !== 'object') {
          continue;
        }
        // entityTypeName is the declaring parent type for resolveToBatch.
        const aliasParentType = ctx.schema.getType(alias.entityTypeName);
        if (
          (aliasParentType &&
            (isObjectType(aliasParentType) || isInterfaceType(aliasParentType)) &&
            !parentMatchesIslandType(p, aliasParentType, ctx.schema)) ||
          !parentAndAncestorsMatchTypeGuards(
            p,
            ancestors,
            node.parentTypeGuard,
            node.ancestorTypeGuards,
            ctx.schema,
          )
        ) {
          continue;
        }
        const existingIdx = byParent.get(p);
        if (existingIdx != null) {
          parentsWithPaths[existingIdx]!.gatewayPaths.push(gatewayPath);
          continue;
        }
        byParent.set(p, parentsWithPaths.length);
        parentsWithPaths.push({ parent: p, gatewayPaths: [gatewayPath] });
      }
    }
  }
  if (!parentsWithPaths.length) {
    return;
  }

  const assignResolveToField = (parent: Record<string, any>, fieldValue: any) => {
    const apply = (obj: Record<string, any>) => {
      // Same dual-write merge as resolveToWrite: overlapping interface nodes can
      // both write author { id } / author { name }; replace still wins for null.
      if (
        fieldValue != null &&
        isPlanResolvedField(obj, responseKey) &&
        Object.prototype.hasOwnProperty.call(obj, responseKey) &&
        obj[responseKey] != null
      ) {
        defineDataProperty(obj, responseKey, mergeRootValues(obj[responseKey], fieldValue));
      } else {
        defineDataProperty(obj, responseKey, fieldValue);
      }
      markPlanResolvedField(obj, responseKey);
    };
    apply(parent);
    const forksMap = ctx.entityForks;
    if (!forksMap) {
      return;
    }
    const seenForks = new Set<Record<string, any>>([parent]);
    const queue = [...(forksMap.get(parent) ?? [])];
    while (queue.length) {
      const fork = queue.shift()!;
      if (seenForks.has(fork)) {
        continue;
      }
      seenForks.add(fork);
      apply(fork);
      const next = forksMap.get(fork);
      if (next?.length) {
        queue.push(...next);
      }
    }
  };

  const clientFieldNode = batch.clientFieldNode;
  const templates = additionalArgTemplates;
  const templateEntries = templates != null ? Object.entries(templates) : [];
  // Plan stamps needsFieldArgs; fall back to runtime detect when absent.
  const needsFieldArgs =
    batch.needsFieldArgs ??
    (templatesNeedFieldArgs(templates) ||
      resolveToJsonSelectionsNeedFieldArgs(
        sourceArgsJsonSelection,
        additionalArgsJsonSelection,
        resultSelection,
      ));
  let fieldArgs: Record<string, any> = {};
  let gatewayFieldType: GraphQLOutputType | undefined;
  if (declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))) {
    const gf = declaringType.getFields()[clientFieldNode?.name.value ?? responseKey];
    gatewayFieldType = gf?.type;
  }
  if (clientFieldNode && needsFieldArgs) {
    let gatewayField: { type: any; args?: any } | undefined;
    if (declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))) {
      gatewayField = declaringType.getFields()[clientFieldNode.name.value];
    }
    if (gatewayField) {
      ensureUsedVariableValues(batch.usedVariableNames, ctx.variableValues, ctx.variableCoercers);
      fieldArgs = getArgumentValues(
        gatewayField as any,
        clientFieldNode,
        asGetArgumentValuesVariables(ctx.variableValues),
      );
    }
  }

  const groups: BatchArgGroup[] = [];
  const groupByExtraArgs = new Map<string, BatchArgGroup>();

  for (let i = 0; i < parentsWithPaths.length; i++) {
    const { parent, gatewayPaths } = parentsWithPaths[i]!;
    // Root parents are the empty ctx.data bag; read keys / `{root…}` from
    // rootValue only (never ctx.data — sibling mutation results live there).
    const isRootParent = parent === ctx.data && gatewayPaths.every(p => p.length === 0);
    const keySource: Record<string, any> = isRootParent
      ? ctx.rootValue != null && typeof ctx.rootValue === 'object'
        ? (ctx.rootValue as Record<string, any>)
        : Object.create(null)
      : parent;
    const extraArgs: Record<string, any> = {};
    const selectionResolverData = () => {
      const gatewayParentType =
        declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))
          ? declaringType
          : getDefinedRootType(ctx.schema, ctx.operation.operation);
      const primaryPath = gatewayPaths[0] ?? [];
      const infoPath = responsePathFromSegments(
        toClientPath([...primaryPath, responseKey], ctx.clientResponseKeys),
        gatewayParentType.name,
      );
      const clientFieldName = clientFieldNode?.name.value ?? responseKey;
      return {
        root: keySource,
        args: fieldArgs,
        context: ctx.contextValue,
        info: {
          schema: ctx.schema,
          parentType: gatewayParentType,
          fieldName: clientFieldName,
          fieldNodes: clientFieldNode ? [clientFieldNode] : [sourceField],
          fragments: ctx.fragments,
          operation: ctx.operation,
          variableValues: ctx.variableValues,
          path: infoPath ?? {
            typename: gatewayParentType.name,
            key: responseKey,
            prev: undefined,
          },
          rootValue: ctx.rootValue,
          returnType: gatewayFieldType,
        },
        env: typeof process !== 'undefined' ? process.env : {},
      };
    };
    if (additionalArgsJsonSelection?.trim()) {
      const mapped = applyResolveToJsonSelection(
        additionalArgsJsonSelection,
        selectionResolverData(),
      );
      if (mapped != null && typeof mapped === 'object' && !Array.isArray(mapped)) {
        // Clone so later object-template writes cannot mutate parent objects.
        Object.assign(extraArgs, clonePlainBatchArgs(mapped));
      }
    }
    // Non-`$batch` JSON sourceArgs (e.g. `locale: $this.locale` with classic
    // keysArg) must group parents by the evaluated args, same as object templates.
    if (
      sourceArgsJsonSelection?.trim() &&
      !resolveToJsonSourceArgsUsesBatch(sourceArgsJsonSelection)
    ) {
      const mapped = applyResolveToJsonSelection(sourceArgsJsonSelection, selectionResolverData());
      if (mapped != null && typeof mapped === 'object' && !Array.isArray(mapped)) {
        // Clone before object additionalArgs templates write nested paths.
        Object.assign(extraArgs, clonePlainBatchArgs(mapped));
      }
    }
    if (templateEntries.length) {
      const gatewayParentType =
        declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))
          ? declaringType
          : getDefinedRootType(ctx.schema, ctx.operation.operation);
      const primaryPath = gatewayPaths[0] ?? [];
      const infoPath = responsePathFromSegments(
        toClientPath([...primaryPath, responseKey], ctx.clientResponseKeys),
        gatewayParentType.name,
      );
      const clientFieldName = clientFieldNode?.name.value ?? responseKey;
      // Same resolverData shape as resolveToWrite (no infoStub).
      const info = {
        schema: ctx.schema,
        parentType: gatewayParentType,
        fieldName: clientFieldName,
        fieldNodes: clientFieldNode ? [clientFieldNode] : [sourceField],
        fragments: ctx.fragments,
        operation: ctx.operation,
        variableValues: ctx.variableValues,
        path: infoPath ?? {
          typename: gatewayParentType.name,
          key: responseKey,
          prev: undefined,
        },
        rootValue: ctx.rootValue,
      };
      const resolverData = {
        root: keySource,
        args: fieldArgs,
        context: ctx.contextValue,
        info: {
          ...info,
          returnType: gatewayFieldType,
        },
        env: typeof process !== 'undefined' ? process.env : {},
      };
      for (const [argPath, template] of templateEntries) {
        deepSetPath(extraArgs, argPath, evaluateResolveToArgValue(template, resolverData));
      }
    }
    const groupIdentity = stableBatchArgsIdentity(extraArgs);
    let group = groupByExtraArgs.get(groupIdentity);
    if (!group) {
      group = {
        extraArgs,
        keys: [],
        identityToIndex: new Map(),
        parentIndices: [],
        parentKeyIndex: [],
      };
      groupByExtraArgs.set(groupIdentity, group);
      groups.push(group);
    }
    group.parentIndices.push(i);
    const key = keyField ? deepGetPath(keySource, keyField) : undefined;
    if (key == null) {
      group.parentKeyIndex.push(-1);
      // Classic batchDelegate: null/undefined join key resolves to null (not []).
      assignResolveToField(parent, null);
      if (parent === ctx.data) {
        maybeAbortMutationAfterNullifiedRoot(
          ctx,
          responseKey,
          batch.clientFieldNode?.name.value ?? responseKey,
        );
      }
      continue;
    }
    // JSON `$batch` selections that read multiple parent fields must dedupe on
    // the full mapped identity, not only the inferred join key.
    const identity = stableBatchArgsIdentity(
      sourceArgsJsonSelection?.trim()
        ? jsonBatchParentIdentity(keySource, keyField, sourceArgsJsonSelection)
        : key,
    );
    let idx = group.identityToIndex.get(identity);
    if (idx == null) {
      idx = group.keys.length;
      group.identityToIndex.set(identity, idx);
      group.keys.push(key);
    }
    group.parentKeyIndex.push(idx);
  }

  const activeGroups = groups.filter(g => g.keys.length > 0);
  if (!activeGroups.length) {
    return;
  }

  const runGroup = (group: BatchArgGroup): MaybePromise<void> =>
    runResolveToBatchGroup({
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
    });

  if (activeGroups.length === 1) {
    return runGroup(activeGroups[0]!);
  }
  const settled = activeGroups.map(runGroup);
  if (settled.some(isPromise)) {
    return Promise.all(settled.map(r => (isPromise(r) ? r : Promise.resolve(r)))).then(
      () => undefined,
    );
  }
}
