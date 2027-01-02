import {
  getArgumentValues as getArgumentValuesImport,
  getNamedType as getNamedTypeImport,
  GraphQLError,
  isInterfaceType as isInterfaceTypeImport,
  isObjectType as isObjectTypeImport,
  isUnionType as isUnionTypeImport,
  Kind,
  OperationTypeNode,
} from 'graphql';
import type {
  DocumentNode,
  FieldNode,
  GraphQLOutputType,
  OperationDefinitionNode,
  SelectionSetNode,
} from 'graphql';
import {
  createDefaultExecutor,
  mergeFields as mergeFieldsImport,
  OBJECT_SUBSCHEMA_SYMBOL as OBJECT_SUBSCHEMA_SYMBOL_IMPORT,
  toClientPath,
} from '@graphql-tools/delegate';
import type { Subschema } from '@graphql-tools/delegate';
import {
  asGetArgumentValuesVariables as asGetArgumentValuesVariablesImport,
  getDefinedRootType as getDefinedRootTypeImport,
} from '@graphql-tools/utils';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import { getStitchingInfo as getStitchingInfoImport } from '../../getStitchingInfo.js';
import { evaluateResolveToArgValue, templatesNeedFieldArgs } from '../plan/resolveTo/arg/index.js';
import {
  applyResolveToJsonSelection,
  isResolveToDottedResultSelection,
  resolveToJsonSelectionsNeedFieldArgs,
} from '../plan/resolveTo/jsonSelection/index.js';
import { compileLeafKeySelection } from '../plan/selection/leafKeys.js';
import {
  collectUsedVariableNames,
  filterVariableDefinitions,
} from '../plan/selection/usedVariables.js';
import { isPlanResolvedField, markPlanResolvedField } from '../planResolvedFields.js';
import { fragmentsUsedBy } from '../referencedFragments.js';
import { parentWithStitchKeysAsFields } from '../stitchKeyAlias.js';
import type { BackboneExecutionContext, QueryPlanNode } from '../types.js';
import {
  clientFieldHasDifferentResolveToSource,
  deepSetPath,
  matchEntityParent as matchEntityParentImport,
} from './batchFetchNode.js';
import { tryExecuteEntitiesBatchWithContext } from './contextBatch.js';
import { executeDelegatedDocument } from './delegateDocument.js';
import { remapsAtGatewayPath } from './dependencyRemaps.js';
import {
  collectEntitiesAtPathWithPaths as collectEntitiesAtPathWithPathsImport,
  collectEntitiesWithAncestorsAtPath as collectEntitiesWithAncestorsAtPathImport,
  type ParentWithGatewayPath,
} from './entitiesAtPath.js';
import {
  markNullEntityKeys,
  parentHasNullMergeKey,
  tryExecuteEntitiesBatch,
} from './entityBatch.js';
import {
  beginEntityReuseNode,
  entityReuseAllowed,
  mergeSelectionRootResponseNames,
  registerReuseProducer,
  rememberEntityForReuse,
  representationHash,
  seedEntityReuseFromRootValue,
  tryReuseEntityIntoParent as tryReuseEntityIntoParentImport,
} from './entityReuse.js';
import {
  emitSatisfiabilityIfUnresolvable,
  errorFromFetchThrow,
  errorPathSuffixUnder,
  harvestEmbeddedErrors,
  locateRootFieldErrors,
  maybeAbortMutationAfterNullifiedRoot,
  pushMergeResolverErrors,
  responsePathFromSegments,
} from './errors.js';
import { awaitMaybePromises, getSubschemaExecutor } from './executors.js';
import { defineDataProperty } from './hydrateEventPayload.js';
import { parentMatchesIslandType } from './islandNode.js';
import { leafKeysFromSelection } from './leafKeys.js';
import {
  annotateValue,
  mergeEntityIntoParent,
  mergeRootValues,
  stampConcreteTypename,
  stampSubschema,
} from './mergeResults.js';
import { planHasActiveConcreteResolveToWrite } from './resolveTo/activeConcreteNode.js';
import {
  coerceProjectedResolveToLeaf,
  extractResolveToResult,
  extractResolveToResultFromSelection,
  parseResolveToResultSegments,
  prepareResolveToWriteValue,
  resolveToNodeReturnType,
} from './resolveTo/write.js';
import { stampStitchTypenamesFromInjects as stampStitchTypenamesFromInjectsImport } from './runtimeTypename.js';
import {
  entityResultForParent as entityResultForParentImport,
  trackSharedResults as trackSharedResultsImport,
} from './sharedResults.js';
import { stampStitchKeysFromSelection as stampStitchKeysFromSelectionImport } from './stitchKeySelection.js';
import { parentAndAncestorsMatchTypeGuards } from './typeGuards.js';
import { pushUnlocatedEntityErrors } from './unlocatedErrors.js';
import {
  ensureUsedVariableValues,
  isLeafOutputType,
  markLocalRootLeafKey,
  pickClientVariables,
  unwrapNullabilityAliases,
} from './variables.js';

// Capture live ESM bindings once (vitest export-getter tax).
const getArgumentValues = getArgumentValuesImport;
const getNamedType = getNamedTypeImport;
const isInterfaceType = isInterfaceTypeImport;
const isObjectType = isObjectTypeImport;
const isUnionType = isUnionTypeImport;
const mergeFields = mergeFieldsImport;
const OBJECT_SUBSCHEMA_SYMBOL = OBJECT_SUBSCHEMA_SYMBOL_IMPORT;
const asGetArgumentValuesVariables = asGetArgumentValuesVariablesImport;
const getDefinedRootType = getDefinedRootTypeImport;
const getStitchingInfo = getStitchingInfoImport;
const matchEntityParent = matchEntityParentImport;
const tryReuseEntityIntoParent = tryReuseEntityIntoParentImport;
const entityResultForParent = entityResultForParentImport;
const trackSharedResults = trackSharedResultsImport;
const stampStitchTypenamesFromInjects = stampStitchTypenamesFromInjectsImport;
const stampStitchKeysFromSelection = stampStitchKeysFromSelectionImport;
const collectEntitiesAtPathWithPaths = collectEntitiesAtPathWithPathsImport;
const collectEntitiesWithAncestorsAtPath = collectEntitiesWithAncestorsAtPathImport;

export type ExecuteFetchNodeOptions = {
  /**
   * Always remember entity snapshots into the reuse index (prefetch path).
   * Prefetch is not a plan node, so {@link beginEntityReuseNode} would otherwise
   * skip remember when `entityNodeCount` is 1.
   */
  forceRememberReuse?: boolean;
  /** Override {@link QueryPlanNode} flattenPaths (root-depth prefetch subset). */
  flattenPathsOverride?: NonNullable<Extract<QueryPlanNode, { kind: 'Fetch' }>['flattenPaths']>;
};

/**
 * Early entity HTTP for nodes annotated with prefetchDependsOn. Seeds
 * representation reuse; the real node still runs after full dependsOn to wire
 * nested parents (usually without a second upstream call).
 */
export function prefetchEntityFetch(
  node: Extract<QueryPlanNode, { kind: 'Fetch' }>,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  if (!node.prefetchFlattenPaths?.length || !node.entityTypeName) {
    return;
  }
  return executeFetchNode(node, ctx, {
    forceRememberReuse: true,
    flattenPathsOverride: node.prefetchFlattenPaths,
  });
}

export function executeFetchNode(
  node: Extract<QueryPlanNode, { kind: 'Fetch' }>,
  ctx: BackboneExecutionContext,
  opts?: ExecuteFetchNodeOptions,
): MaybePromise<void> {
  const executor = getSubschemaExecutor(node.subschema, ctx.contextValue);

  // First-class `@resolveTo`: fetch a subgraph root field for each parent at
  // flattenPaths and write into parent[responseKey] (optional resultPath).
  if (node.resolveToWrite && node.rootField && node.flattenPaths?.length) {
    const {
      responseKey,
      argsFromParent,
      argsFromFieldArgs,
      sourceArgTemplates,
      sourceArgsJsonSelection,
      clientFieldNode,
      resultPath,
      resultSelection,
      operation: sourceOperation,
    } = node.resolveToWrite;
    const sourceField = node.rootField;
    const declaringTypeName =
      node.parentTypeName ??
      (node.flattenPaths[0]?.length
        ? undefined
        : getDefinedRootType(ctx.schema, ctx.operation.operation)?.name);
    const declaringType = declaringTypeName ? ctx.schema.getType(declaringTypeName) : undefined;
    // One fetch per unique parent, but keep every gateway path so errors
    // surface under each response location (shared parent, multi flattenPaths).
    const parentsWithPaths: Array<{
      parent: Record<string, any>;
      gatewayPaths: Array<Array<string | number>>;
    }> = [];
    const byParent = new Map<Record<string, any>, number>();
    for (const path of node.flattenPaths) {
      for (const { entity: p, ancestors, gatewayPath } of collectEntitiesWithAncestorsAtPath(
        ctx.data,
        path,
      )) {
        if (p == null || typeof p !== 'object') {
          continue;
        }
        if (
          (declaringType &&
            (isObjectType(declaringType) || isInterfaceType(declaringType)) &&
            !parentMatchesIslandType(p, declaringType, ctx.schema)) ||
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
        // Concrete type with its own @resolveTo source must not also receive an
        // abstract node's different source — but only when a concrete node for the
        // same responseKey is actually in the plan (Book-only-under-Node must
        // still get nodeAuthor).
        if (
          declaringType &&
          isInterfaceType(declaringType) &&
          clientFieldHasDifferentResolveToSource(
            p,
            declaringType,
            ctx.schema,
            sourceField,
            clientFieldNode,
            node.subschema,
            node.resolveToWrite?.operation,
          ) &&
          planHasActiveConcreteResolveToWrite(
            ctx,
            p.__typename,
            responseKey,
            path,
            ancestors,
            node.neededCoverage,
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
    if (!parentsWithPaths.length) {
      return;
    }
    // Plan stamps needsFieldArgs; fall back to runtime detect when absent.
    const needsFieldArgs =
      node.resolveToWrite?.needsFieldArgs ??
      (templatesNeedFieldArgs(sourceArgTemplates) ||
        resolveToJsonSelectionsNeedFieldArgs(sourceArgsJsonSelection, resultSelection) ||
        (argsFromFieldArgs != null && Object.keys(argsFromFieldArgs).length > 0));
    let fieldArgs: Record<string, any> = {};
    if (clientFieldNode && needsFieldArgs) {
      let gatewayField: { type: any; args?: any } | undefined;
      if (declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))) {
        gatewayField = declaringType.getFields()[clientFieldNode.name.value];
      }
      if (gatewayField) {
        // Match Island / transform-root: apply operation-variable defaults
        // before reading client field args for `{args.*}`.
        ensureUsedVariableValues(
          node.resolveToWrite?.usedVariableNames ?? node.usedVariableNames,
          ctx.variableValues,
          ctx.variableCoercers,
        );
        fieldArgs = getArgumentValues(
          gatewayField as any,
          clientFieldNode,
          asGetArgumentValuesVariables(ctx.variableValues),
        );
      }
    }
    const clientFieldName = clientFieldNode?.name.value ?? sourceField.name.value;
    /** Write value + resolved marker onto parent and any contextual forks. */
    const assignResolveToField = (parent: Record<string, any>, fieldValue: any) => {
      const apply = (obj: Record<string, any>) => {
        // Partially overlapping interface nodes stay separate so OnlyA/OnlyB are
        // not skipped, but a Shared parent can match both. Merge composite
        // writes into the same responseKey (author { id } ∪ author { name })
        // instead of letting the later node overwrite. Seeded parent properties
        // (Query.item returned tags) are not prior plan writes — replace those.
        // Null/error still replaces.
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
    let gatewayFieldType: GraphQLOutputType | undefined;
    if (declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))) {
      gatewayFieldType = declaringType.getFields()[clientFieldName]?.type;
    }
    const writeResolveTo = (
      parent: Record<string, any>,
      gatewayPaths: Array<Array<string | number>>,
      value: any,
      selectionResolverData?: Record<string, any>,
    ) => {
      const pushFieldError = (raw: unknown) => {
        const gqlErr = errorFromFetchThrow(raw, node.subschema, responseKey, sourceField);
        const originalPath =
          (raw instanceof GraphQLError ? raw.path : undefined) ??
          (gqlErr instanceof GraphQLError ? gqlErr.path : undefined);
        for (const gatewayPath of gatewayPaths) {
          const fieldPath = [...gatewayPath, responseKey];
          let suffix = [...errorPathSuffixUnder(originalPath, fieldPath)];
          // After `resultPath` projection the GraphQLError.path is still
          // source-relative (`items.0.profile.name`). Strip consumed projection
          // segments from the suffix (or recover them from the original path)
          // so we never report `book.projected.items.0.profile.name`.
          if (resultPath && originalPath?.length) {
            const resultSegs = parseResolveToResultSegments(resultPath);
            if (
              resultSegs.length &&
              suffix.length >= resultSegs.length &&
              resultSegs.every((seg, i) => String(suffix[i]) === seg)
            ) {
              suffix = suffix.slice(resultSegs.length);
            } else if (!suffix.length) {
              for (let start = 0; start <= originalPath.length - resultSegs.length; start++) {
                if (resultSegs.every((seg, i) => String(originalPath[start + i]) === seg)) {
                  suffix = originalPath.slice(start + resultSegs.length).map(s => s);
                  break;
                }
              }
            }
          }
          ctx.errors.push(
            new GraphQLError(gqlErr.message, {
              originalError: gqlErr.originalError ?? (raw instanceof Error ? raw : undefined),
              nodes: gqlErr.nodes,
              source: gqlErr.source,
              positions: gqlErr.positions,
              path: [...fieldPath, ...suffix],
              extensions: gqlErr.extensions,
            }),
          );
        }
        assignResolveToField(parent, null);
        if (parent === ctx.data) {
          maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, clientFieldName);
        }
      };
      // Only real Error / GraphQLError — duck-typed `{message,extensions}` JSON
      // scalars must not be treated as GraphQL errors.
      if (value instanceof Error) {
        pushFieldError(value);
        return;
      }
      // Extract first (list projection + index walk), then harvest embedded
      // GraphQLError leaves along the gateway path and re-annotate / coerce.
      const extracted = resultSelection
        ? extractResolveToResultFromSelection(
            value,
            resultSelection,
            selectionResolverData ?? {
              root: parent,
              args: fieldArgs,
              context: ctx.contextValue,
              info: { returnType: gatewayFieldType },
              env: typeof process !== 'undefined' ? process.env : {},
            },
          )
        : extractResolveToResult(value, resultPath);
      if (extracted instanceof Error) {
        pushFieldError(extracted);
        return;
      }
      const primaryPath = [...(gatewayPaths[0] ?? []), responseKey];
      // Relocate embedded errors onto the gateway field path (post-resultPath
      // extract) and fan out to every shared-parent response location.
      const harvestedErrors: Error[] = [];
      const harvested = harvestEmbeddedErrors(
        extracted,
        primaryPath,
        harvestedErrors,
        undefined,
        true,
        resultPath ? parseResolveToResultSegments(resultPath) : undefined,
      );
      for (const err of harvestedErrors) {
        const gqlErr = err instanceof GraphQLError ? err : new GraphQLError(String(err));
        const suffix =
          Array.isArray(gqlErr.path) &&
          gqlErr.path.length >= primaryPath.length &&
          primaryPath.every((seg, i) => gqlErr.path![i] === seg)
            ? gqlErr.path.slice(primaryPath.length)
            : [];
        for (const gatewayPath of gatewayPaths) {
          ctx.errors.push(
            new GraphQLError(gqlErr.message, {
              originalError: gqlErr.originalError ?? (err instanceof Error ? err : undefined),
              nodes: gqlErr.nodes,
              source: gqlErr.source,
              positions: gqlErr.positions,
              path: [...gatewayPath, responseKey, ...suffix],
              extensions: gqlErr.extensions,
            }),
          );
        }
      }
      // Do not unwrapNullabilityAliases here — delegate already handled overlap
      // aliases; a second unwrap would rename client `_nullable_*` response keys.
      let written = prepareResolveToWriteValue(harvested, gatewayFieldType, node.subschema);
      // `resultPath` extraction yields wire leaves (delegation parsed the
      // wrapper object, not the projected child). Coerce once before marking
      // LOCAL_ROOT_LEAF so projection does not serialize wire as internal.
      if (
        (resultPath || (resultSelection && isResolveToDottedResultSelection(resultSelection))) &&
        written != null &&
        gatewayFieldType != null &&
        isLeafOutputType(gatewayFieldType)
      ) {
        written = coerceProjectedResolveToLeaf(written, gatewayFieldType);
      }
      assignResolveToField(parent, written);
      // Root scalar resolveToWrite: mark LOCAL_ROOT_LEAF_KEYS like Island leaves
      // so mixed Fetch siblings don't re-parse the internal value.
      if (
        parent === ctx.data &&
        written != null &&
        gatewayFieldType != null &&
        isLeafOutputType(gatewayFieldType)
      ) {
        markLocalRootLeafKey(ctx.data, responseKey);
      }
      if (parent === ctx.data && written == null) {
        maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, clientFieldName);
      }
    };
    const jobs = parentsWithPaths.map(({ parent, gatewayPaths }) => {
      // Root `@resolveTo` parents are `ctx.data` (empty bag); `{root.*}` must
      // read only GraphQL rootValue — never fall back to sibling mutation
      // results already written into `ctx.data`.
      const isRootParent = parent === ctx.data && gatewayPaths.every(p => p.length === 0);
      const rootArgSource: Record<string, any> = isRootParent
        ? ctx.rootValue != null && typeof ctx.rootValue === 'object'
          ? (ctx.rootValue as Record<string, any>)
          : Object.create(null)
        : parent;
      const primaryPath = gatewayPaths[0] ?? [];
      // Gateway GraphQLResolveInfo for `{info.*}` (classic additionalResolvers
      // bind the stitched field, not the remote root field). Keep `returnType`
      // only on the interpolator copy — `delegateToSchema` must not inherit the
      // gateway field's returnType or it skips remote type validation.
      const gatewayParentType =
        declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))
          ? declaringType
          : getDefinedRootType(ctx.schema, ctx.operation.operation);
      // Stamp leaf typename so `{info.path.typename}` resolves to the gateway
      // parent (e.g. Target), not undefined / Query.
      const infoPath = responsePathFromSegments(
        toClientPath([...primaryPath, responseKey], ctx.clientResponseKeys),
        gatewayParentType.name,
      );
      const infoBase = {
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
      const interpolationInfo = {
        ...infoBase,
        returnType: gatewayFieldType,
      };
      const args: Record<string, any> = {};
      const resolverData = {
        root: rootArgSource,
        args: fieldArgs,
        context: ctx.contextValue,
        info: interpolationInfo,
        env: typeof process !== 'undefined' ? process.env : {},
      };
      if (sourceArgTemplates && Object.keys(sourceArgTemplates).length) {
        for (const [argPath, template] of Object.entries(sourceArgTemplates)) {
          deepSetPath(args, argPath, evaluateResolveToArgValue(template, resolverData));
        }
      } else if (sourceArgsJsonSelection?.trim()) {
        // JSONSelection alone populates runtime args on JSON Fetch nodes.
        // `argsFromParent` remains for plan-time dependency analysis only so
        // nested aliases cannot also be sent as top-level subgraph arguments.
        const mapped = applyResolveToJsonSelection(sourceArgsJsonSelection, resolverData);
        if (mapped != null && typeof mapped === 'object' && !Array.isArray(mapped)) {
          Object.assign(args, mapped);
        } else if (mapped !== undefined) {
          deepSetPath(args, 'input', mapped);
        }
      } else {
        if (argsFromParent) {
          for (const [argName, parentKey] of Object.entries(argsFromParent)) {
            args[argName] = parentKey.includes('.')
              ? parentKey
                  .split('.')
                  .reduce((cur: any, seg) => (cur == null ? cur : cur[seg]), rootArgSource)
              : rootArgSource[parentKey];
          }
        }
        if (argsFromFieldArgs) {
          for (const [argName, argsKey] of Object.entries(argsFromFieldArgs)) {
            args[argName] = argsKey.includes('.')
              ? argsKey
                  .split('.')
                  .reduce((cur: any, seg) => (cur == null ? cur : cur[seg]), fieldArgs)
              : fieldArgs[argsKey];
          }
        }
      }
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
                infoBase as any,
                nodeReturnType,
              )
            : Promise.reject(new Error('resolveTo node is missing a plan-time delegated document')),
        value => writeResolveTo(parent, gatewayPaths, value, resolverData),
        err => {
          const gqlErr = errorFromFetchThrow(err, node.subschema, responseKey, sourceField);
          for (const gatewayPath of gatewayPaths) {
            ctx.errors.push(
              new GraphQLError(gqlErr.message, {
                originalError: gqlErr.originalError ?? (err instanceof Error ? err : undefined),
                nodes: gqlErr.nodes,
                source: gqlErr.source,
                positions: gqlErr.positions,
                path: [...gatewayPath, responseKey],
                extensions: gqlErr.extensions,
              }),
            );
          }
          assignResolveToField(parent, null);
          if (parent === ctx.data) {
            maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, clientFieldName);
          }
        },
      );
    });
    return awaitMaybePromises(jobs);
  }

  if (node.rootField && (node.rootFields?.length ?? 0) > 1) {
    const document = node.document;
    if (!document) {
      for (const field of node.rootFields!) {
        const responseKey = field.alias?.value ?? field.name.value;
        ctx.errors.push(
          new GraphQLError(`Missing prebuilt document for root field ${field.name.value}`, {
            extensions: { code: 'MISSING_STITCH_PLAN_DOCUMENT' },
          }),
        );
        if (!(responseKey in ctx.data)) {
          ctx.data[responseKey] = null;
        }
      }
      return;
    }
    let variables: Record<string, any> | undefined;
    if (node.variableNames?.length) {
      ensureUsedVariableValues(node.variableNames, ctx.variableValues, ctx.variableCoercers);
      variables = pickClientVariables(node.variableNames, ctx);
    }
    const request: ExecutionRequest = {
      document,
      variables,
      context: ctx.contextValue,
      rootValue: node.subschema.rootValue ?? ctx.rootValue,
      operationType: ctx.operation.operation,
      operationName: ctx.operation.name?.value,
      signal: ctx.signal,
      subgraphName: node.subschema.name,
    };
    const writeField = (
      field: FieldNode,
      index: number,
      value: any,
      errors: readonly GraphQLError[],
    ) => {
      const responseKey = field.alias?.value ?? field.name.value;
      if (errors.length) {
        const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
        const fieldDef = rootType.getFields()[field.name.value];
        const returnTypeName = fieldDef ? getNamedType(fieldDef.type).name : undefined;
        const mergeSel =
          returnTypeName != null ? node.subschema.merge?.[returnTypeName]?.selectionSet : undefined;
        const skipKeys =
          typeof mergeSel === 'string' ? mergeSelectionRootResponseNames(mergeSel) : [];
        ctx.errors.push(
          ...locateRootFieldErrors(
            errors as GraphQLError[],
            responseKey,
            field,
            skipKeys,
            field.selectionSet ? compileLeafKeySelection(field.selectionSet) : undefined,
            ctx,
          ),
        );
      }
      if (value !== undefined) {
        const annotated: any = annotateValue(
          unwrapNullabilityAliases(value),
          errors,
          node.subschema,
          new WeakSet(),
          ctx.wireFinalResult === true,
        );
        if (annotated != null) {
          stampStitchTypenamesFromInjects(
            annotated,
            node.rootFieldTypenameInjects?.[index],
            ctx.schema,
          );
          const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
          const fieldDef = rootType.getFields()[field.name.value];
          if (fieldDef) {
            stampConcreteTypename(annotated, fieldDef.type);
          }
        }
        stampSubschema(ctx.data, node.subschema, undefined, ctx.wireFinalResult === true);
        if (responseKey in ctx.data) {
          ctx.data[responseKey] = mergeRootValues(ctx.data[responseKey], annotated);
        } else {
          ctx.data[responseKey] = annotated;
        }
        const injects = node.rootFieldKeyInjects?.[index];
        if (injects != null) {
          stampStitchKeysFromSelection(ctx.data[responseKey], injects, ctx.schema);
        }
        const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
        const fieldDef = rootType.getFields()[field.name.value];
        seedEntityReuseFromRootValue(ctx, node.subschema, annotated, fieldDef?.type);
      } else if (errors.length && !(responseKey in ctx.data)) {
        ctx.data[responseKey] = null;
      }
    };
    const writeMergedResult = (result: ExecutionResult) => {
      const located = result.errors?.length ? (result.errors as GraphQLError[]) : [];
      const produced: Array<Record<string, any>> = [];
      node.rootFields!.forEach((field, index) => {
        const responseKey = field.alias?.value ?? field.name.value;
        const fieldErrors = located.filter(
          error => !error.path?.length || error.path[0] === responseKey,
        );
        const value =
          result.data && responseKey in result.data ? result.data[responseKey] : undefined;
        writeField(field, index, value, fieldErrors);
        const rootVal = ctx.data[responseKey];
        if (Array.isArray(rootVal)) {
          for (const item of rootVal) {
            if (item != null && typeof item === 'object' && !Array.isArray(item)) {
              produced.push(item);
            }
          }
        } else if (rootVal != null && typeof rootVal === 'object') {
          produced.push(rootVal);
        }
      });
      registerReuseProducer(ctx, node.id, produced);
    };
    // Per-root retries must not share a DataLoader batch: one root's null
    // response would otherwise null the healthy sibling through splitResult.
    const retryExecutor = node.subschema.executor ?? createDefaultExecutor(node.subschema.schema);
    const refetchRootsSeparately = () => {
      const operation = document.definitions.find(
        (definition): definition is OperationDefinitionNode =>
          definition.kind === Kind.OPERATION_DEFINITION,
      );
      if (operation == null) {
        writeMergedResult({ data: null });
        return;
      }
      const jobs = node.rootFields!.map((field, index) => {
        const responseKey = field.alias?.value ?? field.name.value;
        const selection = operation.selectionSet.selections.find(selectionNode => {
          if (selectionNode.kind !== Kind.FIELD) {
            return false;
          }
          return (selectionNode.alias?.value ?? selectionNode.name.value) === responseKey;
        });
        if (selection == null) {
          writeField(field, index, undefined, [
            new GraphQLError(`Missing root selection for ${responseKey}`),
          ]);
          return undefined;
        }
        const usedVars = collectUsedVariableNames(selection);
        const selectionSet: SelectionSetNode = {
          kind: Kind.SELECTION_SET,
          selections: [selection],
        };
        const kept =
          document.definitions.length > 1 ? fragmentsUsedBy(document, selectionSet) : null;
        if (kept != null) {
          for (const name of kept.variables) {
            usedVars.add(name);
          }
        }
        const single: DocumentNode = {
          kind: Kind.DOCUMENT,
          definitions: [
            {
              ...operation,
              variableDefinitions: filterVariableDefinitions(
                operation.variableDefinitions,
                usedVars,
              ),
              selectionSet,
            },
            ...(kept?.fragments ?? []),
          ],
        };
        return handleMaybePromise(
          () => retryExecutor({ ...request, document: single }) as MaybePromise<ExecutionResult>,
          (singleResult: ExecutionResult) => {
            const fieldErrors = singleResult.errors?.length
              ? (singleResult.errors as GraphQLError[])
              : [];
            const value =
              singleResult.data && responseKey in singleResult.data
                ? singleResult.data[responseKey]
                : undefined;
            writeField(field, index, value, fieldErrors);
          },
          (err: unknown) => {
            ctx.errors.push(errorFromFetchThrow(err, node.subschema, responseKey, field));
            if (!(responseKey in ctx.data)) {
              ctx.data[responseKey] = null;
            }
          },
        );
      });
      return awaitMaybePromises(jobs);
    };
    return handleMaybePromise(
      () => executor(request) as MaybePromise<ExecutionResult>,
      (result: ExecutionResult) => {
        // A non-null sibling failure nulls the whole subgraph response. Re-fetch
        // each root alone so a successful sibling keeps its value and the
        // original subgraph error stays attached to the failing field.
        if (result.data == null && result.errors?.length) {
          return refetchRootsSeparately();
        }
        writeMergedResult(result);
      },
      () => refetchRootsSeparately(),
    );
  }

  if (node.rootField) {
    const responseKey = node.rootField.alias?.value ?? node.rootField.name.value;
    const rootFieldNode = node.rootField;
    const writeRootResult = (value: any, errors: readonly GraphQLError[] = []) => {
      if (errors.length) {
        // Skip merge-key leaves when expanding whole-root throws so shared-root
        // Parallel failures land on payload fields (`fail`) not keys (`id`).
        const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
        const fieldDef = rootType.getFields()[rootFieldNode.name.value];
        const returnTypeName = fieldDef ? getNamedType(fieldDef.type).name : undefined;
        const mergeSel =
          returnTypeName != null ? node.subschema.merge?.[returnTypeName]?.selectionSet : undefined;
        const skipKeys =
          typeof mergeSel === 'string' ? mergeSelectionRootResponseNames(mergeSel) : [];
        ctx.errors.push(
          ...locateRootFieldErrors(
            errors as GraphQLError[],
            responseKey,
            rootFieldNode,
            skipKeys,
            node.rootLeafKeySelection,
            ctx,
          ),
        );
      }
      if (value !== undefined) {
        const skipDeep = ctx.wireFinalResult === true;
        const unwrapped = unwrapNullabilityAliases(value);
        const annotated: any = annotateValue(
          unwrapped,
          errors,
          node.subschema,
          new WeakSet(),
          skipDeep,
        );
        if (annotated != null) {
          stampStitchTypenamesFromInjects(annotated, node.stitchTypenameInjects, ctx.schema);
          const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
          const fieldDef = rootType.getFields()[rootFieldNode.name.value];
          if (fieldDef) {
            stampConcreteTypename(annotated, fieldDef.type);
          }
        }
        // Root data bag must carry OBJECT_SUBSCHEMA so projection treats Fetch
        // root leaves (including scalars) as wire — annotateValue cannot stamp
        // primitives. Local Island keys still force fromSubgraph=false in projection.
        // Wire path skips when there are no unpathed errors (wire projection).
        stampSubschema(ctx.data, node.subschema, undefined, skipDeep);
        if (responseKey in ctx.data) {
          ctx.data[responseKey] = mergeRootValues(ctx.data[responseKey], annotated);
        } else {
          ctx.data[responseKey] = annotated;
        }
        if (node.stitchKeyInjects != null) {
          stampStitchKeysFromSelection(ctx.data[responseKey], node.stitchKeyInjects, ctx.schema);
        }
        // Root Query results (users / topProducts) share entity IDs with later
        // nested stubs — seed reuse so overlapping `_entities` nodes skip HTTP.
        {
          const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
          const fieldDef = rootType.getFields()[rootFieldNode.name.value];
          seedEntityReuseFromRootValue(ctx, node.subschema, annotated, fieldDef?.type);
          // Plan-stamped reuseFrom producers: register root objects.
          const produced: Array<Record<string, any>> = [];
          const rootVal = ctx.data[responseKey];
          if (Array.isArray(rootVal)) {
            for (const item of rootVal) {
              if (item != null && typeof item === 'object' && !Array.isArray(item)) {
                produced.push(item);
              }
            }
          } else if (rootVal != null && typeof rootVal === 'object') {
            produced.push(rootVal);
          }
          registerReuseProducer(ctx, node.id, produced);
        }
      } else if (errors.length && !(responseKey in ctx.data)) {
        // Subgraph down / errors-only result: expose null for the root key
        // so finalizeRootResult can apply nullability bubbling.
        ctx.data[responseKey] = null;
      }
      maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, rootFieldNode.name.value);
    };

    const writeRootThrowFailure = (err: unknown) => {
      ctx.errors.push(errorFromFetchThrow(err, node.subschema, responseKey, rootFieldNode));
      if (!(responseKey in ctx.data)) {
        ctx.data[responseKey] = null;
      }
      maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, rootFieldNode.name.value);
    };

    // Rename / encapsulate / defer transforms need delegateToSchema —
    // prebuilt documents use gateway field names and would miss subgraph renames.
    // Match Hive #2734: fieldName = schema field name, write returned value.
    if (node.subschema.transforms?.length) {
      const nodeSubschema = node.subschema;
      const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
      const fieldDef = rootType.getFields()[rootFieldNode.name.value];
      let args: Record<string, any> = {};
      if (node.needsArgumentValues !== false && fieldDef) {
        ensureUsedVariableValues(node.variableNames, ctx.variableValues, ctx.variableCoercers);
        args = getArgumentValues(
          fieldDef,
          rootFieldNode,
          asGetArgumentValuesVariables(ctx.variableValues),
        );
      }
      const info = {
        schema: ctx.schema,
        parentType: rootType,
        returnType: fieldDef?.type,
        fieldName: rootFieldNode.name.value,
        fieldNodes: [rootFieldNode],
        fragments: ctx.fragments,
        operation: ctx.operation,
        variableValues: ctx.variableValues,
        path: { typename: rootType.name, key: responseKey, prev: undefined },
        rootValue: ctx.rootValue,
      } as any;
      return handleMaybePromise(
        () =>
          node.delegatedDocument != null
            ? executeDelegatedDocument(
                node.delegatedDocument,
                nodeSubschema,
                args,
                ctx,
                info as any,
                fieldDef?.type,
              )
            : Promise.reject(
                new Error('transformed root node is missing a plan-time delegated document'),
              ),
        value => writeRootResult(value),
        writeRootThrowFailure,
      );
    }

    // Plan prebuilds documents (both @skip/@include Condition branches).
    // Execute only selects the node and binds variables — never rebuilds docs.
    const document = node.document;
    if (!document) {
      return writeRootThrowFailure(
        new GraphQLError(`Missing prebuilt document for root field ${rootFieldNode.name.value}`, {
          extensions: { code: 'MISSING_STITCH_PLAN_DOCUMENT' },
        }),
      );
    }
    // Same bind rules as Island / merge hops: ensure used names, then pick wire.
    let variables: Record<string, any> | undefined;
    if (node.variableNames?.length) {
      ensureUsedVariableValues(node.variableNames, ctx.variableValues, ctx.variableCoercers);
      variables = pickClientVariables(node.variableNames, ctx);
    }

    const request: ExecutionRequest = {
      document,
      variables,
      context: ctx.contextValue,
      rootValue: node.subschema.rootValue ?? ctx.rootValue,
      operationType: ctx.operation.operation,
      operationName: ctx.operation.name?.value,
      signal: ctx.signal,
      subgraphName: node.subschema.name,
    };

    return handleMaybePromise(
      () => executor(request) as MaybePromise<ExecutionResult>,
      (result: ExecutionResult) => {
        const located = result.errors?.length ? (result.errors as GraphQLError[]) : [];
        if (result.data && responseKey in result.data) {
          writeRootResult(result.data[responseKey], located);
        } else {
          writeRootResult(undefined, located);
        }
      },
      writeRootThrowFailure,
    );
  }

  const flattenPaths = opts?.flattenPathsOverride ?? node.flattenPaths;
  if (!node.entityTypeName || !flattenPaths?.length) {
    return;
  }

  // Federation `@fromContext` nodes collect ancestors themselves and group by
  // context tuples — do not fall through to representation-only batching.
  if (node.contextArguments?.length) {
    return tryExecuteEntitiesBatchWithContext(node, node.subschema, ctx);
  }

  // Cast/Flatten: hydrate parents matching this entity type, including
  // concrete implementers of an @interfaceObject interface (User -> NodeWithName)
  // and union merge stubs (StubMajor under Major) — shared with BatchFetch.
  // Retain concrete gateway paths (with list indices) for batch error remap.
  // Reuse one located buffer across flatten paths so each node does not allocate
  // a fresh collector array for every path entry.
  let parentsWithPaths: ParentWithGatewayPath[] = [];
  const parents: Array<Record<string, any>> = [];
  const seen = new Set<Record<string, any>>();
  const located: Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }> = [];
  for (const path of flattenPaths) {
    located.length = 0;
    collectEntitiesAtPathWithPaths(ctx.data, path, located);
    for (const { entity: p, gatewayPath } of located) {
      if (matchEntityParent(p, node.entityTypeName, ctx.schema) && !seen.has(p)) {
        seen.add(p);
        parentsWithPaths.push({ parent: p, gatewayPath });
        parents.push(p);
      }
    }
  }
  if (!parentsWithPaths.length) {
    return;
  }

  // Copy by rep-hash when an earlier node already remembered this subschema+type.
  // The first node skips the hash (cache is empty); the last node skips remember.
  // Prefetch bumps entityNodeCount in the plan index so remember sticks for the
  // real node's nested wiring (see buildEntityReusePlanIndex).
  const reusePhase = entityReuseAllowed(ctx)
    ? beginEntityReuseNode(ctx, node.subschema, node.entityTypeName)
    : { tryReuse: false, remember: false };
  if (opts?.forceRememberReuse) {
    reusePhase.remember = true;
  }
  // Plan-stamped reuseFrom runs even when hash tryReuse is off (leanWire).
  // After prefetch, producers are already registered under this node's id —
  // treat that as sources/copy so nested parents with the same merge key can
  // skip a second HTTP without the hash store (reuseFrom-only).
  // Contextual identity is never passed here.
  let reuseFrom = node.reuseFrom;
  if (
    !opts?.forceRememberReuse &&
    (reuseFrom == null || reuseFrom.length === 0) &&
    node.id != null &&
    (ctx.reuseProducersById?.get(node.id)?.length ?? 0) > 0
  ) {
    reuseFrom = [node.id];
  }
  if (!opts?.forceRememberReuse && (reusePhase.tryReuse || (reuseFrom?.length ?? 0) > 0)) {
    parentsWithPaths = parentsWithPaths.filter(
      ({ parent: p }) =>
        !tryReuseEntityIntoParent(
          ctx,
          node.subschema,
          node.entityTypeName!,
          p,
          node.selectionSet,
          undefined,
          node.reuseSelection,
          reuseFrom,
        ),
    );
    if (!parentsWithPaths.length) {
      return;
    }
    parents.length = 0;
    for (const pp of parentsWithPaths) {
      parents.push(pp.parent);
    }
  }

  const stitchingInfo = getStitchingInfo(ctx.schema);
  const mergedTypeInfo = stitchingInfo?.mergedTypes[node.entityTypeName];
  if (!mergedTypeInfo) {
    return;
  }

  const type = ctx.schema.getType(node.entityTypeName);
  // Object types, @interfaceObject interfaces, and merged unions (Major) all
  // carry merge resolvers.
  if (!isObjectType(type) && !isInterfaceType(type) && !isUnionType(type)) {
    return;
  }

  // Execute the planned target directly instead of re-running
  // delegationPlanBuilder, which can mark the node non-proxiable based on
  // source *schema* keys even when the parent object already has them.
  const resolver = mergedTypeInfo.resolvers.get(node.subschema);
  if (!resolver) {
    // Fall back to mergeFields when no explicit merge resolver is registered.
    const planningParentField: FieldNode = {
      kind: Kind.FIELD,
      name: { kind: Kind.NAME, value: node.entityTypeName },
      selectionSet: node.selectionSet,
    };
    const jobs: MaybePromise<any>[] = [];
    for (const parent of parents) {
      const sourceSubschema =
        ((parent as any)[OBJECT_SUBSCHEMA_SYMBOL] as Subschema | undefined) ?? node.subschema;
      const info = {
        schema: ctx.schema,
        parentType: type,
        returnType: type,
        fieldName: node.entityTypeName,
        fieldNodes: [planningParentField],
        fragments: ctx.fragments,
        operation: ctx.operation,
        variableValues: ctx.variableValues,
        path: {
          typename: node.entityTypeName,
          key: flattenPaths[0]!.at(-1),
          prev: undefined,
        },
      } as any;
      jobs.push(
        mergeFields(mergedTypeInfo, parent, sourceSubschema, ctx.contextValue, info, [
          planningParentField,
        ]),
      );
    }
    return handleMaybePromise(
      () => awaitMaybePromises(jobs),
      () => {
        for (const parent of parents) {
          stampSubschema(parent, node.subschema, undefined, ctx.wireFinalResult === true);
          if (reusePhase.remember) {
            rememberEntityForReuse(
              ctx,
              node.subschema,
              node.entityTypeName!,
              parent,
              undefined,
              'entity',
              opts?.forceRememberReuse === true,
            );
          }
        }
      },
    );
  }

  const info = {
    schema: ctx.schema,
    parentType: type,
    returnType: type,
    fieldName: node.entityTypeName,
    fieldNodes: [
      {
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: node.entityTypeName },
        selectionSet: node.selectionSet,
      },
    ],
    fragments: ctx.fragments,
    operation: ctx.operation,
    variableValues: ctx.variableValues,
    path: {
      typename: node.entityTypeName,
      key: flattenPaths[0]!.at(-1),
      prev: undefined,
    },
  } as any;

  const nodeSubschema = node.subschema;

  // Hive-style: one batched _entities node for all parents (single
  // batchDelegateToSchema / DataLoader batch instead of N resolver entries).
  const batched = tryExecuteEntitiesBatch(
    node,
    parentsWithPaths,
    nodeSubschema,
    ctx,
    reusePhase.remember,
  );
  if (batched !== undefined) {
    return batched;
  }

  // Dedupe same-rep parents within this node (classic args merges have no
  // argsFromKeys batch path). Resolve once per representation hash, fan out.
  // Keep each sibling's gatewayPath so failures report every affected path
  // (['books', 0, 'title'] and ['books', 1, 'title']), not only flattenPaths[0].
  const groups = new Map<string, ParentWithGatewayPath[]>();
  const unhashed: ParentWithGatewayPath[] = [];
  for (const pp of parentsWithPaths) {
    const remaps = remapsAtGatewayPath(node, ctx.data, pp.gatewayPath);
    let hash = representationHash(
      remaps ? parentWithStitchKeysAsFields(pp.parent, remaps) : pp.parent,
      nodeSubschema,
      node.entityTypeName!,
    );
    if (hash && node.dependencyRemapsByScope) {
      hash += JSON.stringify(remaps ?? null);
    }
    if (!hash) {
      unhashed.push(pp);
      continue;
    }
    let list = groups.get(hash);
    if (!list) {
      list = [];
      groups.set(hash, list);
    }
    list.push(pp);
  }

  const shared =
    node.sharedResultGroups == null
      ? undefined
      : trackSharedResults(node, ctx.data, parentsWithPaths.length, groups.size + unhashed.length);
  let sharedIndex = 0;
  const resolveInto = (primary: ParentWithGatewayPath, siblings: ParentWithGatewayPath[]) => {
    const keyFields = node.mergeKeyNames;
    const remaps = remapsAtGatewayPath(node, ctx.data, primary.gatewayPath);
    const keyedParent = parentWithStitchKeysAsFields(primary.parent, remaps);
    const checkedParent = remaps ? keyedParent : primary.parent;
    // Explicit null-keys from a prior node: skip without SATISFIABILITY_ERROR.
    if (keyFields?.length && parentHasNullMergeKey(checkedParent, keyFields)) {
      return;
    }
    // Unresolvable leftover (bio needing email): do not call merge with
    // undefined keys — emit SATISFIABILITY_ERROR instead of a variable error.
    if (
      emitSatisfiabilityIfUnresolvable(
        ctx,
        checkedParent,
        nodeSubschema,
        node.entityTypeName!,
        node.selectionSet,
        primary.gatewayPath,
        mergedTypeInfo,
        node.leafKeySelection,
        keyFields,
      )
    ) {
      return;
    }
    return handleMaybePromise(
      () =>
        resolver(
          keyedParent,
          ctx.contextValue,
          info,
          nodeSubschema,
          node.selectionSet,
          undefined,
          type as any,
        ),
      resolverResult => {
        if (resolverResult == null || typeof resolverResult !== 'object') {
          const stitchingInfo = getStitchingInfo(ctx.schema);
          for (const { parent: p } of siblings) {
            markNullEntityKeys(
              p,
              nodeSubschema,
              node.entityTypeName!,
              stitchingInfo,
              node.selectionSet,
              node.nullEntityLeafNames,
              node.allMergeKeyNames,
            );
          }
          return;
        }
        if (resolverResult instanceof Error) {
          // Stamp per requested leaf at every grouped gateway path.
          for (const { gatewayPath, parent: p } of siblings) {
            const parentTypeName = p?.__typename;
            pushMergeResolverErrors(
              ctx,
              resolverResult,
              gatewayPath,
              node.selectionSet,
              typeof parentTypeName === 'string' ? parentTypeName : undefined,
              node.leafKeySelection,
            );
          }
          return;
        }
        const entity = resolverResult as Record<string, any>;
        pushUnlocatedEntityErrors(ctx, entity, () =>
          siblings.flatMap(({ gatewayPath, parent: p }) =>
            leafKeysFromSelection(node.leafKeySelection, ctx.schema, p?.__typename).map(leaf => [
              ...gatewayPath,
              leaf,
            ]),
          ),
        );
        const mergedParents: Array<Record<string, any>> = [];
        const index = sharedIndex++;
        for (const { parent: p } of siblings) {
          mergeEntityIntoParent(
            p,
            shared === undefined ? entity : entityResultForParent(entity, shared, index, p),
            ctx.schema,
            node.subschema,
            ctx,
            node.stitchKeyInjects,
            node.stitchTypenameInjects,
          );
          mergedParents.push(p);
          if (reusePhase.remember) {
            rememberEntityForReuse(
              ctx,
              node.subschema,
              node.entityTypeName!,
              p,
              undefined,
              'entity',
              opts?.forceRememberReuse === true,
            );
          }
        }
        registerReuseProducer(ctx, node.id, mergedParents);
      },
      err => {
        // Subschema down / reject: keep parent object and record field errors
        // instead of failing the whole plan (microservice-down parity).
        for (const { gatewayPath, parent: p } of siblings) {
          const parentTypeName = p?.__typename;
          pushMergeResolverErrors(
            ctx,
            err,
            gatewayPath,
            node.selectionSet,
            typeof parentTypeName === 'string' ? parentTypeName : undefined,
            node.leafKeySelection,
          );
        }
      },
    );
  };

  const jobs: MaybePromise<any>[] = [];
  for (const group of groups.values()) {
    jobs.push(resolveInto(group[0]!, group));
  }
  for (const pp of unhashed) {
    jobs.push(resolveInto(pp, [pp]));
  }

  return handleMaybePromise(
    () => awaitMaybePromises(jobs),
    () => undefined,
  );
}
