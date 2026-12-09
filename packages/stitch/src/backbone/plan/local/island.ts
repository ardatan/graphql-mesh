import { getNamedType, isInterfaceType, isObjectType, Kind, OperationTypeNode } from 'graphql';
import type { ArgumentNode, FieldNode, FragmentDefinitionNode, GraphQLSchema } from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { stampRunIf } from '../../runIf.js';
import type { PathSegment, StitchPlanNode } from '../../types.js';
import { stripOwnSkipIncludeDirectives } from '../complete/runIfRoot.js';
import { islandFlattenPaths } from '../optimize/paths.js';
import {
  argsFromFieldArgTemplates,
  argsFromParentTemplates,
  flattenSourceArgTemplates,
  mergeFlattenedResolveToArgTemplates,
  parseResolveToArgPath,
  remoteFieldNameForResolveTo,
  resolveToBatchSourceSelection,
  resolveToSourceSelection,
  SIMPLE_RESOLVE_TO_PARENT_PATH,
  validateResolveToConfig,
} from '../resolveTo/config.js';
import type { ResolveToArgValue } from '../resolveTo/config.js';
import {
  remapRootPathsInResolveToTemplates,
  resolveToRssRemapsForField,
} from '../resolveTo/deps.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import {
  readResolveToConfigForTypeField,
  resolveToAliasErrorsForTypeField,
} from '../resolveTo/interfaceInherit.js';
import { compileResolveToJsonArgs } from '../resolveTo/jsonArgs.js';
import {
  argsFromParentFromJsonSelection,
  joinKeyFieldFromBatchSourceArgs,
  remapJsonSelectionParentRefs,
  subgraphArgNamesFromJsonSelection,
} from '../resolveTo/jsonSelection/index.js';
import { descendGuardScope, resolveHopTypeGuards } from '../typeGuards.js';
import type { LocalHopGuardScope } from '../typeGuards.js';
import { planContinueAfterLocalField } from './continue.js';
import { findSubschemaByName, isGatewayListField } from './continueHelpers.js';
import { skipIncludeGateFromDirectives } from './hopMetaMore.js';

/**
 * Gateway-local field (additionalResolvers / @resolveTo).
 * Prefer a first-class Fetch hop when `@resolveTo` names a subgraph field;
 * `__typename` (encapsulate) stays an Island. Nested locals hang on `continue`.
 */
export function planLocalFieldIsland(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  parentTypeName: string,
  fieldNode: FieldNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  flattenPath: PathSegment[],
  planCtx: PlanCtx,
  incompleteReasons: Set<string>,
  guardScope?: LocalHopGuardScope,
): StitchPlanNode {
  const parentType = schema.getType(parentTypeName);
  const field =
    parentType && (isObjectType(parentType) || isInterfaceType(parentType))
      ? parentType.getFields()[fieldNode.name.value]
      : undefined;
  const responseKey = fieldNode.alias?.value ?? fieldNode.name.value;
  const childPath = [...flattenPath, responseKey];
  const hopTypeGuards = resolveHopTypeGuards(schema, parentTypeName, guardScope);
  const childGuardScope = field
    ? descendGuardScope(
        schema,
        guardScope,
        parentTypeName,
        flattenPath.length,
        getNamedType(field.type).name,
      )
    : undefined;

  // Field @skip/@include → hop runIf (AND with any parent fragment stampRunIf).
  // Strip own gates from the stored fieldNode — runIf owns gating (avoids
  // repeating non-repeatable directives when parents were also stamped on).
  const gate = skipIncludeGateFromDirectives(fieldNode.directives);
  if ('omit' in gate) {
    return { kind: 'Parallel', nodes: [] };
  }

  // Root locals (empty flattenPath) must omit flattenPaths so execute uses the
  // root-Island path (original root resolve, mutation abort, scalar leaves).
  // Nested locals keep flattenPaths: [parentPath].
  const islandFlattenPaths = flattenPath.length ? [flattenPath] : undefined;

  const resolveToLocationLabel = `field ${parentTypeName}.${fieldNode.name.value}`;
  const parentForResolveTo =
    parentType && (isObjectType(parentType) || isInterfaceType(parentType))
      ? parentType
      : undefined;
  const resolveToAliasMsgs = resolveToAliasErrorsForTypeField(
    parentForResolveTo,
    fieldNode.name.value,
    resolveToLocationLabel,
  );
  if (resolveToAliasMsgs.length) {
    for (const reason of resolveToAliasMsgs) {
      incompleteReasons.add(reason);
    }
  }
  // Concrete implementing types often declare the field without repeating
  // `@resolveTo`; fall back to the same field on implemented interfaces.
  const resolveTo = readResolveToConfigForTypeField(
    parentForResolveTo,
    fieldNode.name.value,
    resolveToLocationLabel,
  );
  if (resolveTo && resolveTo.sourceFieldName === '__typename') {
    const continuePlan = field
      ? planContinueAfterLocalField(
          schema,
          stitchingInfo,
          field,
          fieldNode,
          fragments,
          variableValues,
          childPath,
          planCtx,
          incompleteReasons,
          undefined,
          childGuardScope,
        )
      : undefined;
    const island: StitchPlanNode = {
      kind: 'Island',
      parentTypeName,
      ...hopTypeGuards,
      fieldNode: stripOwnSkipIncludeDirectives(fieldNode),
      flattenPaths: islandFlattenPaths,
      // Encapsulate namespace: write sourceTypeName without additionalResolvers.
      resolveToTypename: resolveTo.sourceTypeName,
      continue: continuePlan,
    };
    return gate.clauses.length ? stampRunIf(island, gate.clauses) : island;
  }

  // First-class `@resolveTo`:
  // - Batch (`keysArg` + `keyField`): BatchFetch + resolveToBatch (one packed
  //   keys call). Nested / dotted additionalArgs+sourceArgs flatten to templates.
  //   Parent-scoped `{root…}` extra args stay BatchFetch; execute groups
  //   parents by identical evaluated args so locales do not leak across parents.
  // - Per-parent string templates: Fetch + resolveToWrite via interpolator
  //   (including bare `{root}`, `{info.*}`, brackets, JSON-pointer, nested
  //   object args, `sourceSelectionSet`, and `resultType`).
  if (resolveTo) {
    const subschema = findSubschemaByName(stitchingInfo, resolveTo.sourceName);
    // Prefer transformedSchema: rename transforms expose public names
    // (`writers`) that delegateToSchema remaps to transport (`authors`).
    // Raw schema is only for encapsulate/prefix fallbacks that strip to the
    // original transport field.
    const transformedSchema = subschema?.transformedSchema;
    const rawSchema = subschema?.schema;
    const transformedQuery = transformedSchema?.getQueryType();
    const transformedMutation = transformedSchema?.getMutationType();
    const transformedRoot =
      transformedQuery && resolveTo.sourceTypeName === transformedQuery.name
        ? transformedQuery
        : transformedMutation && resolveTo.sourceTypeName === transformedMutation.name
          ? transformedMutation
          : transformedSchema?.getType(resolveTo.sourceTypeName);
    const queryType = rawSchema?.getQueryType();
    const mutationType = rawSchema?.getMutationType();
    const rawRoot =
      queryType && resolveTo.sourceTypeName === queryType.name
        ? queryType
        : mutationType && resolveTo.sourceTypeName === mutationType.name
          ? mutationType
          : rawSchema?.getType(resolveTo.sourceTypeName);
    let remoteFieldName: string | undefined;
    // Schema that owns remoteFieldName — must match for resolveToBatchSourceSelection
    // abstract wrappers (transformed `writers` vs raw `authors`).
    let remoteFieldSchema: GraphQLSchema | undefined = rawSchema;
    if (
      transformedRoot &&
      transformedSchema &&
      (isObjectType(transformedRoot) || isInterfaceType(transformedRoot)) &&
      transformedRoot.getFields()[resolveTo.sourceFieldName] != null
    ) {
      // Public/transformed name — execute uses delegateToSchema when transforms exist.
      remoteFieldName = resolveTo.sourceFieldName;
      remoteFieldSchema = transformedSchema;
    } else {
      // Prefer the field as it exists on the transport subgraph. Encapsulate
      // stamps `_encapsulated_<name>_<field>` on the gateway (subgraph or group
      // name); the remote still exposes the original field name. Prefix
      // transforms may also leave `Githubsearch` on the public config.
      remoteFieldName = remoteFieldNameForResolveTo(
        rawRoot,
        resolveTo.sourceFieldName,
        resolveTo.sourceName,
        fieldNode.name.value,
      );
    }
    const remoteHasField = remoteFieldName != null;
    if (!subschema || !remoteHasField) {
      incompleteReasons.add(
        !subschema
          ? `@resolveTo source "${resolveTo.sourceName}" not found for ${parentTypeName}.${fieldNode.name.value}`
          : `@resolveTo source field "${resolveTo.sourceFieldName}" not found on ${resolveTo.sourceName}.${resolveTo.sourceTypeName} for ${parentTypeName}.${fieldNode.name.value}`,
      );
    }
    // Operation from the subschema's actual root type (custom names / encapsulate).
    const sourceOperation =
      (transformedMutation && resolveTo.sourceTypeName === transformedMutation.name) ||
      (mutationType && resolveTo.sourceTypeName === mutationType.name)
        ? OperationTypeNode.MUTATION
        : OperationTypeNode.QUERY;

    const configErrors =
      subschema && remoteHasField
        ? validateResolveToConfig(resolveTo, `field ${parentTypeName}.${fieldNode.name.value}`)
        : [];

    const {
      sourceArgsJsonSelection,
      additionalArgsJsonSelection,
      sourceArgsTranslatedFromObject,
      additionalArgsTranslatedFromObject,
      sourceArgsJsonBatch,
      isResolveToBatch,
    } = compileResolveToJsonArgs(resolveTo);

    if (subschema && remoteHasField && !configErrors.length && isResolveToBatch) {
      // Inject valueKeyField into the client subtree first, then wrap under
      // `result` (`{ items { name id } }`, not `{ items { name } id }`), unless
      // `sourceSelectionSet` supplies the full remote selection. Prefer the
      // abstract-result wrapper when schemas are available.
      // JSON resultSelection must go through resolveToSourceSelection so remote
      // source fields (e.g. `name: displayName`) are fetched on BatchFetch hops.
      const sourceSelection =
        resolveTo.sourceSelectionSet || resolveTo.resultSelection
          ? resolveToSourceSelection(
              fieldNode.selectionSet,
              resolveTo.resultSelection ? { ...resolveTo, result: undefined } : resolveTo,
            )
          : resolveToBatchSourceSelection(
              fieldNode.selectionSet,
              resolveTo.result,
              resolveTo.valueKeyField,
              {
                schema,
                sourceSchema: remoteFieldSchema ?? subschema.schema,
                sourceTypeName: resolveTo.sourceTypeName,
                sourceFieldName: remoteFieldName,
                targetTypeName: parentTypeName,
                targetFieldName: fieldNode.name.value,
                resultType: resolveTo.resultType,
              },
            );
      const keysArgTop = resolveTo.keysArg
        ? parseResolveToArgPath(resolveTo.keysArg)![0]!
        : undefined;
      // Flatten then merge so nested leaves under a shared top-level key compose
      // (shallow `{...sourceArgs,...additionalArgs}` would drop sourceArgs leaves).
      const rssRemaps = resolveToRssRemapsForField(planCtx, parentTypeName, fieldNode.name.value);
      const remappedSourceArgsJson = remapJsonSelectionParentRefs(
        sourceArgsJsonSelection,
        rssRemaps,
      );
      const remappedAdditionalArgsJson = remapJsonSelectionParentRefs(
        additionalArgsJsonSelection,
        rssRemaps,
      );
      const objectArgTemplates = remapRootPathsInResolveToTemplates(
        mergeFlattenedResolveToArgTemplates(
          sourceArgsTranslatedFromObject
            ? undefined
            : typeof resolveTo.sourceArgs === 'object'
              ? resolveTo.sourceArgs
              : undefined,
          additionalArgsTranslatedFromObject
            ? undefined
            : typeof resolveTo.additionalArgs === 'object'
              ? resolveTo.additionalArgs
              : undefined,
        ),
        rssRemaps,
      );
      const mergedArgTemplates =
        sourceArgsJsonBatch || additionalArgsJsonSelection || sourceArgsJsonSelection
          ? Object.keys(objectArgTemplates).length
            ? objectArgTemplates
            : undefined
          : objectArgTemplates;
      // Remap keyField head when requiredSelectionSet isolation aliased it
      // (profile.id → __mesh_rss_profile.id after client arg conflict).
      let keyField =
        resolveTo.keyField ??
        (sourceArgsJsonBatch ? joinKeyFieldFromBatchSourceArgs(remappedSourceArgsJson) : undefined);
      if (keyField && SIMPLE_RESOLVE_TO_PARENT_PATH.test(keyField)) {
        const parts = keyField.split('.');
        const head = parts[0]!;
        if (rssRemaps[head]) {
          parts[0] = rssRemaps[head]!;
          keyField = parts.join('.');
        }
      }
      const argNames = new Set<string>();
      if (keysArgTop && !sourceArgsJsonBatch) {
        argNames.add(keysArgTop);
      }
      if (mergedArgTemplates) {
        for (const name of Object.keys(mergedArgTemplates)) {
          argNames.add(parseResolveToArgPath(name)?.[0] ?? name.split('.', 1)[0]!);
        }
      }
      if (sourceArgsJsonBatch && remappedSourceArgsJson) {
        for (const name of subgraphArgNamesFromJsonSelection(remappedSourceArgsJson)) {
          argNames.add(name);
        }
      }
      if (remappedAdditionalArgsJson) {
        for (const name of subgraphArgNamesFromJsonSelection(remappedAdditionalArgsJson)) {
          argNames.add(name);
        }
      }
      const argNodes: ArgumentNode[] = [...argNames].map(argName => ({
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: argName },
        value: { kind: Kind.STRING, value: '' },
      }));
      const sourceFieldNode: FieldNode = {
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: remoteFieldName },
        arguments: argNodes.length ? argNodes : undefined,
        selectionSet: sourceSelection.selections.length ? sourceSelection : undefined,
      };
      // Continue against the @resolveTo source — not the first merged target.
      const continuePlan = field
        ? planContinueAfterLocalField(
            schema,
            stitchingInfo,
            field,
            fieldNode,
            fragments,
            variableValues,
            childPath,
            planCtx,
            incompleteReasons,
            subschema,
            childGuardScope,
          )
        : undefined;
      const batch: StitchPlanNode = {
        kind: 'BatchFetch',
        subschema,
        ...hopTypeGuards,
        aliases: [
          {
            alias: responseKey,
            entityTypeName: parentTypeName,
            selectionSet: sourceSelection,
            flattenPaths: [flattenPath],
          },
        ],
        resolveToBatch: {
          responseKey,
          keyField,
          keysArg: sourceArgsJsonBatch ? undefined : resolveTo.keysArg,
          valueKeyField: resolveTo.valueKeyField,
          listReturnType: isGatewayListField(field?.type),
          resultPath: resolveTo.resultSelection ? undefined : resolveTo.result,
          resultSelection: resolveTo.resultSelection,
          rootField: sourceFieldNode,
          operation: sourceOperation,
          additionalArgTemplates:
            mergedArgTemplates && Object.keys(mergedArgTemplates).length
              ? mergedArgTemplates
              : undefined,
          additionalArgsJsonSelection: remappedAdditionalArgsJson,
          sourceArgsJsonSelection: remappedSourceArgsJson,
          clientFieldNode: fieldNode,
          parentTypeName,
          sourceTypeName: resolveTo.sourceTypeName,
          gatewayReturnTypeName: field ? getNamedType(field.type).name : undefined,
          sourceSelectionSet: resolveTo.sourceSelectionSet,
          resultType: resolveTo.resultType,
        },
        continue: continuePlan,
      };
      return gate.clauses.length ? stampRunIf(batch, gate.clauses) : batch;
    }

    if (subschema && remoteHasField && !configErrors.length && !isResolveToBatch) {
      const rssRemaps = resolveToRssRemapsForField(planCtx, parentTypeName, fieldNode.name.value);
      const sourceArgsJsonFetch = sourceArgsJsonSelection && !sourceArgsJsonBatch;
      const remappedSourceArgsJson = remapJsonSelectionParentRefs(
        sourceArgsJsonFetch ? sourceArgsJsonSelection : undefined,
        rssRemaps,
      );
      const flatTemplates =
        sourceArgsJsonFetch || sourceArgsTranslatedFromObject
          ? undefined
          : remapRootPathsInResolveToTemplates(
              flattenSourceArgTemplates(
                typeof resolveTo.sourceArgs === 'object' ? resolveTo.sourceArgs : undefined,
              ),
              rssRemaps,
            );
      const argNodes: ArgumentNode[] = [];
      const seenArgNames = new Set<string>();
      const registerArgName = (argName: string) => {
        if (seenArgNames.has(argName)) {
          return;
        }
        seenArgNames.add(argName);
        argNodes.push({
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: argName },
          value: { kind: Kind.STRING, value: '' },
        });
      };
      if (flatTemplates) {
        for (const argPath of Object.keys(flatTemplates)) {
          registerArgName(parseResolveToArgPath(argPath)?.[0] ?? argPath.split('.', 1)[0]!);
        }
      }
      if (sourceArgsJsonFetch && remappedSourceArgsJson) {
        for (const argName of subgraphArgNamesFromJsonSelection(remappedSourceArgsJson)) {
          registerArgName(argName);
        }
      }
      const sourceSelection = resolveToSourceSelection(
        fieldNode.selectionSet,
        resolveTo.resultSelection ? { ...resolveTo, result: undefined } : resolveTo,
      );
      const sourceFieldNode: FieldNode = {
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: remoteFieldName },
        arguments: argNodes.length ? argNodes : undefined,
        selectionSet: sourceSelection.selections.length ? sourceSelection : undefined,
      };
      // Continue against the @resolveTo source — not the first merged target.
      const continuePlan = field
        ? planContinueAfterLocalField(
            schema,
            stitchingInfo,
            field,
            fieldNode,
            fragments,
            variableValues,
            childPath,
            planCtx,
            incompleteReasons,
            subschema,
            childGuardScope,
          )
        : undefined;
      // Remapped flat templates drive execute interpolation; argsFromParent
      // still derives join paths from the remapped `{root.*}` strings.
      const remappedSourceArgs: Record<string, ResolveToArgValue> | undefined =
        flatTemplates && Object.keys(flatTemplates).length ? flatTemplates : undefined;
      const fetch: StitchPlanNode = {
        kind: 'Fetch',
        subschema,
        rootField: sourceFieldNode,
        selectionSet: sourceSelection,
        flattenPaths: [flattenPath],
        parentTypeName,
        ...hopTypeGuards,
        resolveToWrite: {
          responseKey,
          argsFromParent: remappedSourceArgs
            ? argsFromParentTemplates(remappedSourceArgs, schema, parentTypeName)
            : argsFromParentFromJsonSelection(remappedSourceArgsJson),
          argsFromFieldArgs: sourceArgsTranslatedFromObject
            ? undefined
            : argsFromFieldArgTemplates(
                typeof resolveTo.sourceArgs === 'object' ? resolveTo.sourceArgs : undefined,
              ),
          sourceArgTemplates: remappedSourceArgs,
          sourceArgsJsonSelection: remappedSourceArgsJson,
          clientFieldNode: fieldNode,
          resultPath: resolveTo.resultSelection ? undefined : resolveTo.result,
          resultSelection: resolveTo.resultSelection,
          sourceSelectionSet: resolveTo.sourceSelectionSet,
          resultType: resolveTo.resultType,
          valueKeyField: resolveTo.valueKeyField,
          operation: sourceOperation,
        },
        continue: continuePlan,
      };
      return gate.clauses.length ? stampRunIf(fetch, gate.clauses) : fetch;
    }
    // resolveTo was present with a resolvable remote field but failed shape
    // validation (partial batch args, unsupported interpolation root, invalid
    // arg path). Surface the specific diagnostics instead of falling back to a
    // resolverless Island.
    if (subschema && remoteHasField) {
      if (configErrors.length) {
        for (const reason of configErrors) {
          incompleteReasons.add(reason);
        }
      } else {
        incompleteReasons.add(
          `@resolveTo for ${parentTypeName}.${fieldNode.name.value} could not be planned as a Fetch/BatchFetch hop`,
        );
      }
    }
  }

  const continuePlan = field
    ? planContinueAfterLocalField(
        schema,
        stitchingInfo,
        field,
        fieldNode,
        fragments,
        variableValues,
        childPath,
        planCtx,
        incompleteReasons,
        undefined,
        childGuardScope,
      )
    : undefined;
  const island: StitchPlanNode = {
    kind: 'Island',
    parentTypeName,
    ...hopTypeGuards,
    fieldNode: stripOwnSkipIncludeDirectives(fieldNode),
    flattenPaths: islandFlattenPaths,
    continue: continuePlan,
  };
  return gate.clauses.length ? stampRunIf(island, gate.clauses) : island;
}
