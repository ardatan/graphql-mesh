import {
  getNullableType,
  GraphQLError,
  isListType,
  Kind,
  OperationTypeNode,
  parseType,
  visit,
} from 'graphql';
import type {
  ArgumentNode,
  ASTNode,
  DocumentNode,
  FieldNode,
  FragmentDefinitionNode,
  GraphQLSchema,
  SelectionSetNode,
  TypeNode,
  VariableDefinitionNode,
} from 'graphql';
import { createDefaultExecutor, type Subschema } from '@graphql-tools/delegate';
import { relocatedError } from '@graphql-tools/utils';
import type { ExecutionRequest, ExecutionResult, Executor } from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import {
  bindContextSelectionPathForFlattenPath,
  contextProviderParentDepth,
  providerOccurrenceAllocKey,
  readContextValue,
  resolveContextAncestor,
  stableStringifyContext,
} from '../contextArguments.js';
import {
  buildBatchedMergeDocument,
  getBatchedMergeEntry,
  inferMergeArgName,
  mergeArgsFromKeys,
} from '../mergeEntry.js';
import type {
  BackboneExecutionContext,
  PathSegment,
  StitchContextArgument,
  StitchPlanNode,
} from '../types.js';
import { matchEntityParent as matchEntityParentImport } from './batchFetchNode.js';
import { collectEntitiesWithAncestorsAtPath, forkEntityAtGatewayPath } from './entitiesAtPath.js';
import { normalizeExecutorRejection } from './entityBatch.js';
import {
  batchedKeyIdentity,
  rememberEntityForReuse,
  tryReuseEntityIntoParent as tryReuseEntityIntoParentImport,
} from './entityReuse.js';
import { isGraphQLErrorLike, leafResponseKeysFromSelection } from './errors.js';
import { awaitMaybePromises, getSubschemaExecutor } from './executors.js';
import { mergeEntityIntoParent } from './mergeResults.js';
import {
  addClientVariableDefinitions,
  mergeVariableName,
  pickClientVariables,
  remapMergeArgsToVariables,
} from './variables.js';

const matchEntityParent = matchEntityParentImport;
const tryReuseEntityIntoParent = tryReuseEntityIntoParentImport;

/**
 * Federation `@fromContext` entity hop: group entities by distinct context
 * value tuples. Nullable context args alias `_entities_N` into one request;
 * non-null args keep one request per group (serial path).
 */
export type ContextLocatedEntity = {
  entity: Record<string, any>;
  ancestors: object[];
  /** Concrete gateway response path to this entity (includes list indices). */
  gatewayPath: PathSegment[];
  groupKey: string;
  contextVars: Record<string, unknown>;
};

export type ContextGroupPrep = {
  items: ContextLocatedEntity[];
  keys: any[];
  parentKeyIndex: number[];
  contextVars: Record<string, unknown>;
};

export interface ContextAliasedDocument {
  document: DocumentNode;
  responseKeys: string[];
  groupedVariables: Set<string>;
  /** Names that must not be used as group-suffixed vars (client + op vars). */
  reservedVarNames: ReadonlySet<string>;
}

export function tryExecuteEntitiesBatchWithContext(
  node: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  hopSubschema: Subschema,
  ctx: BackboneExecutionContext,
): MaybePromise<void> | undefined {
  const typeName = node.entityTypeName!;
  const contextArguments = node.contextArguments!;
  const entry = getBatchedMergeEntry(hopSubschema, typeName);
  if (!entry) {
    // Contextual Fetch without a batched merge entry must not complete
    // silently — dependents would run without entity hydration. Surface an
    // explicit relocated error on every matched parent path.
    const missing = new GraphQLError(`No batched merge entry for contextual Fetch on ${typeName}`);
    let matched = 0;
    for (const path of node.flattenPaths ?? []) {
      for (const locatedEntity of collectEntitiesWithAncestorsAtPath(ctx.data, path)) {
        if (!matchEntityParent(locatedEntity.entity, typeName, ctx.schema)) {
          continue;
        }
        matched++;
        pushContextEntityError(
          ctx,
          missing,
          {
            ...locatedEntity,
            groupKey: '',
            contextVars: {},
          },
          node.selectionSet,
        );
      }
    }
    return matched > 0 ? Promise.resolve() : undefined;
  }
  const located: ContextLocatedEntity[] = [];
  /** First context groupKey seen for each entity object identity. */
  const seenContextByEntity = new Map<Record<string, any>, string>();
  let matchedEntityCount = 0;
  for (const path of node.flattenPaths ?? []) {
    for (const locatedEntity of collectEntitiesWithAncestorsAtPath(ctx.data, path)) {
      let { entity, ancestors, gatewayPath } = locatedEntity;
      if (!matchEntityParent(entity, typeName, ctx.schema)) {
        continue;
      }
      matchedEntityCount++;
      const contextVars: Record<string, unknown> = {};
      // Per provider occurrence on this entity path: sequential bridges on the
      // same ancestor share allocation (x then x_1); User vs Cart do not.
      const allocatedBridgeKeysByProvider = new Map<string, Set<string>>();
      for (const ca of contextArguments) {
        // Per-entity nearest provider (not the Fetch's representative parentDepth)
        // so coalesced paths at different depths still get the right ancestor.
        const ancestor = resolveContextAncestor(entity, ancestors, ca, ctx.schema);
        // Re-bind bridge ResponseKey using this path's actual provider depth —
        // ca.parentDepth is from flattenPaths[0] and is wrong for mixed-depth
        // siblings (users.wrapper.transactions must not scan Wrapper selections).
        const providerDepth =
          ancestor === undefined
            ? ca.parentDepth
            : contextProviderParentDepth(entity, ancestors, ancestor);
        const occKey = providerOccurrenceAllocKey(path, providerDepth);
        let allocatedBridgeKeys = allocatedBridgeKeysByProvider.get(occKey);
        if (!allocatedBridgeKeys) {
          allocatedBridgeKeys = new Set();
          allocatedBridgeKeysByProvider.set(occKey, allocatedBridgeKeys);
        }
        const selectionPath = bindContextSelectionPathForFlattenPath(
          ca.selectionPath,
          path,
          providerDepth,
          ctx.operation,
          ctx.fragments,
          allocatedBridgeKeys,
        );
        const value =
          ancestor === undefined
            ? null
            : (readContextValue(ancestor, selectionPath, ctx.schema) ?? null);
        contextVars[ca.variableName] = value;
      }
      // Include field/arg names so currency=USD and locale=USD do not collide.
      const groupKey = stableStringifyContext(
        contextArguments.map(ca => ({
          field: ca.fieldName,
          arg: ca.argName,
          value: contextVars[ca.variableName],
        })),
      );
      const priorKey = seenContextByEntity.get(entity);
      if (priorKey !== undefined && priorKey !== groupKey) {
        // Same object at two response paths with different contexts: fork so
        // contextual writes cannot leak across positions.
        entity = forkEntityAtGatewayPath(ctx.data, gatewayPath, entity, ctx);
        ancestors = ancestors.slice();
      }
      seenContextByEntity.set(entity, groupKey);
      // Reuse only when a prior hop stored this representation under the same
      // context identity (rep-only keys must not satisfy contextual fields).
      if (
        tryReuseEntityIntoParent(ctx, hopSubschema, typeName, entity, node.selectionSet, groupKey)
      ) {
        continue;
      }
      located.push({
        entity,
        ancestors,
        gatewayPath,
        groupKey,
        contextVars,
      });
    }
  }
  if (!located.length) {
    // All matched entities were context-aware reused. Return a completed
    // result (not undefined): executeFetchNode returns this path directly
    // (`return tryExecuteEntitiesBatchWithContext(...)`) and never falls
    // through to representation-only batching.
    if (matchedEntityCount > 0) {
      return Promise.resolve();
    }
    return undefined;
  }

  const groups = new Map<string, ContextLocatedEntity[]>();
  for (const item of located) {
    let list = groups.get(item.groupKey);
    if (!list) {
      list = [];
      groups.set(item.groupKey, list);
    }
    list.push(item);
  }

  const selectionWithArgs = applyContextArgsToSelectionSet(
    node.selectionSet,
    contextArguments,
    typeName,
  );
  const schema = (hopSubschema.transformedSchema ?? hopSubschema.schema) as GraphQLSchema;
  const argName = inferMergeArgName(entry.argsFromKeys);
  if (argName == null) {
    return undefined;
  }
  // Client + context vars — merge/group allocators must avoid all of them.
  const reservedVariableNames = new Set(
    (ctx.operation.variableDefinitions ?? []).map(d => d.variable.name.value),
  );
  for (const ca of contextArguments) {
    reservedVariableNames.add(ca.variableName);
  }
  const mergeVar = mergeVariableName(argName, reservedVariableNames);
  const built = buildBatchedMergeDocument(
    schema,
    entry,
    [{ entityTypeName: typeName, selectionSet: selectionWithArgs }],
    ctx.operation.name,
    {
      ...ctx.operation,
      variableDefinitions: [
        ...(ctx.operation.variableDefinitions ?? []),
        ...contextArguments.map((ca): VariableDefinitionNode => ({
          kind: Kind.VARIABLE_DEFINITION,
          variable: {
            kind: Kind.VARIABLE,
            name: { kind: Kind.NAME, value: ca.variableName },
          },
          type: parseTypeString(ca.type),
        })),
      ],
    },
  );
  if (!built) {
    return undefined;
  }
  const resolvedMergeVar = built.mergeVariableName || mergeVar;
  let document = addContextVariableDefinitions(built.document, contextArguments);
  document = addClientVariableDefinitions(document, selectionWithArgs, ctx);
  // Aliased multi-group requests can share the batching executor. Singleton
  // merge fields take the separate-request path and must not be DataLoader-
  // merged: one non-null failure would null sibling groups via splitResult.
  const batchedExecutor = getSubschemaExecutor(hopSubschema, ctx.contextValue);
  const isolatedExecutor: Executor =
    hopSubschema.executor ?? createDefaultExecutor(hopSubschema.schema);

  const prepared: ContextGroupPrep[] = [];
  for (const group of groups.values()) {
    const keys: any[] = [];
    const parentKeyIndex: number[] = new Array(group.length);
    const identityToIndex = new Map<string, number>();
    for (let i = 0; i < group.length; i++) {
      const key = entry.key(group[i]!.entity);
      if (key == null) {
        parentKeyIndex[i] = -1;
        continue;
      }
      const identity = batchedKeyIdentity(entry, key);
      let idx = identityToIndex.get(identity);
      if (idx == null) {
        idx = keys.length;
        identityToIndex.set(identity, idx);
        keys.push(key);
      }
      parentKeyIndex[i] = idx;
    }
    if (!keys.length) {
      continue;
    }
    prepared.push({
      items: group,
      keys,
      parentKeyIndex,
      contextVars: group[0]!.contextVars,
    });
  }
  if (!prepared.length) {
    return undefined;
  }

  const mergeField = schema.getQueryType()?.getFields()[entry.fieldName];
  const mergeReturnsList = mergeField != null && isListType(getNullableType(mergeField.type));

  // Singleton merge fields (e.g. `localeById(id: ID!): Locale`) cannot batch
  // multiple keys in one argsFromKeys call that only forwards ids[0].
  // Bucket parents by key index in one pass (O(items), not O(keys×items)).
  if (!mergeReturnsList) {
    const expanded: ContextGroupPrep[] = [];
    for (const prep of prepared) {
      const buckets: Array<{
        items: ContextLocatedEntity[];
        parentKeyIndex: number[];
      } | null> = new Array(prep.keys.length).fill(null);
      for (let i = 0; i < prep.items.length; i++) {
        const ki = prep.parentKeyIndex[i]!;
        if (ki < 0 || ki >= prep.keys.length) {
          continue;
        }
        let bucket = buckets[ki];
        if (!bucket) {
          bucket = { items: [], parentKeyIndex: [] };
          buckets[ki] = bucket;
        }
        bucket.items.push(prep.items[i]!);
        bucket.parentKeyIndex.push(0);
      }
      for (let ki = 0; ki < prep.keys.length; ki++) {
        const bucket = buckets[ki];
        if (!bucket?.items.length) {
          continue;
        }
        expanded.push({
          items: bucket.items,
          keys: [prep.keys[ki]!],
          parentKeyIndex: bucket.parentKeyIndex,
          contextVars: prep.contextVars,
        });
      }
    }
    prepared.length = 0;
    prepared.push(...expanded);
    if (!prepared.length) {
      return undefined;
    }
  }

  // Alias nullable context groups into one request (gateway `_entities_N` parity).
  // Singleton (non-list) merge fields cannot concatenate aliased list payloads.
  // Non-null merge roots still alias: Federation `_entities: [_Entity]!` is
  // non-null by spec and Apollo Gateway aliases the same way; entity-level
  // failures map into list indices rather than nulling sibling aliases.
  const canAlias =
    mergeReturnsList &&
    prepared.length > 1 &&
    contextArguments.every(ca => !ca.type.trim().endsWith('!'));

  const mergeGroupResult = (prep: ContextGroupPrep, payload: unknown) => {
    let entities = payload;
    if (entry.valuesFromResults != null && entities != null) {
      entities = entry.valuesFromResults(entities, prep.keys);
    }
    if (!Array.isArray(entities)) {
      if (entities instanceof Error) {
        for (const item of prep.items) {
          pushContextEntityError(ctx, entities, item, node.selectionSet);
        }
        return;
      }
      // Singleton merge field: one object result for the single key.
      if (
        !mergeReturnsList &&
        entities != null &&
        typeof entities === 'object' &&
        prep.keys.length === 1
      ) {
        entities = [entities];
      } else {
        return;
      }
    }
    for (let i = 0; i < prep.items.length; i++) {
      const ki = prep.parentKeyIndex[i]!;
      if (ki < 0) {
        continue;
      }
      const entityResult = entities[ki];
      if (entityResult instanceof Error) {
        pushContextEntityError(ctx, entityResult, prep.items[i]!, node.selectionSet);
        continue;
      }
      if (entityResult == null || typeof entityResult !== 'object') {
        continue;
      }
      // Do not pass ctx: contextual results must not propagate into forks of
      // other context groups. Ordinary merges still pass ctx so late ordinary
      // fields reach registered forks.
      mergeEntityIntoParent(
        prep.items[i]!.entity,
        entityResult as Record<string, any>,
        ctx.schema,
        node.subschema,
        undefined,
        node.selectionSet,
      );
      rememberEntityForReuse(
        ctx,
        node.subschema,
        typeName,
        prep.items[i]!.entity,
        prep.items[i]!.groupKey,
      );
    }
  };

  const recordGroupRejection = (prep: ContextGroupPrep, err: unknown) => {
    const error = normalizeExecutorRejection(err);
    for (let i = 0; i < prep.items.length; i++) {
      // Parents whose keys were never submitted (parentKeyIndex -1) must not
      // receive rejection fanout — matches the response-error path.
      if (prep.parentKeyIndex[i]! < 0) {
        continue;
      }
      pushContextEntityError(ctx, error, prep.items[i]!, node.selectionSet);
    }
    return null;
  };

  if (canAlias) {
    const groupVariableNames = [resolvedMergeVar, ...contextArguments.map(ca => ca.variableName)];
    const aliased = writeContextAliasedDocument(document, groupVariableNames, prepared.length);
    if (aliased) {
      const variables: Record<string, unknown> = {
        ...pickClientVariables(document, ctx),
      };
      prepared.forEach((prep, groupIndex) => {
        const groupVars: Record<string, unknown> = {
          ...remapMergeArgsToVariables(
            mergeArgsFromKeys(entry, prep.keys, hopSubschema.schema),
            reservedVariableNames,
          ),
          ...prep.contextVars,
        };
        Object.assign(
          variables,
          renameGroupVariables(
            groupVars,
            aliased.groupedVariables,
            groupIndex,
            aliased.reservedVarNames,
          ),
        );
      });
      return handleMaybePromise(
        () =>
          batchedExecutor({
            document: aliased.document,
            variables,
            context: ctx.contextValue,
            rootValue: hopSubschema.rootValue ?? ctx.rootValue,
            operationType: OperationTypeNode.QUERY,
            signal: ctx.signal,
            subgraphName: hopSubschema.name,
          } satisfies ExecutionRequest) as MaybePromise<ExecutionResult>,
        (result: ExecutionResult) => {
          const counts = prepared.map(p => p.keys.length);
          const unaliased = unaliasContextResult(
            result,
            aliased.responseKeys,
            aliased.responseKeys.map(() => counts),
          );
          if (unaliased.errors?.length) {
            pushMappedContextBatchErrors(
              ctx,
              unaliased.errors,
              prepared,
              true,
              mergeReturnsList,
              node.selectionSet,
            );
          }
          // When valuesFromResults is present, pass each group's full aliased
          // payload before key-count trimming so the callback can map extras
          // (e.g. `[extra, a]` for key `[a]`) onto keys. Without a callback,
          // keep the positional slice of the unaliased concatenation.
          if (entry.valuesFromResults != null && result.data && typeof result.data === 'object') {
            const mergeFieldKey = aliased.responseKeys[0] ?? entry.fieldName;
            for (let groupIndex = 0; groupIndex < prepared.length; groupIndex++) {
              const aliasName = `${mergeFieldKey}_${groupIndex}`;
              mergeGroupResult(
                prepared[groupIndex]!,
                (result.data as Record<string, unknown>)[aliasName],
              );
            }
            return null;
          }
          const payload = unaliased.data?.[entry.fieldName];
          if (!Array.isArray(payload)) {
            return null;
          }
          let offset = 0;
          for (const prep of prepared) {
            mergeGroupResult(prep, payload.slice(offset, offset + prep.keys.length));
            offset += prep.keys.length;
          }
          return null;
        },
        (err: unknown) => {
          for (const prep of prepared) {
            recordGroupRejection(prep, err);
          }
          return null;
        },
      );
    }
  }

  // Singleton separate requests bypass transport batching so one non-null
  // failure cannot null sibling groups through a merged operation.
  const separateExecutor = mergeReturnsList ? batchedExecutor : isolatedExecutor;
  const jobs: MaybePromise<unknown>[] = [];
  for (const prep of prepared) {
    const variables: Record<string, unknown> = {
      ...pickClientVariables(document, ctx),
      ...remapMergeArgsToVariables(
        mergeArgsFromKeys(entry, prep.keys, hopSubschema.schema),
        reservedVariableNames,
      ),
      ...prep.contextVars,
    };
    jobs.push(
      handleMaybePromise(
        () =>
          separateExecutor({
            document,
            variables,
            context: ctx.contextValue,
            rootValue: hopSubschema.rootValue ?? ctx.rootValue,
            operationType: OperationTypeNode.QUERY,
            signal: ctx.signal,
            subgraphName: hopSubschema.name,
          } satisfies ExecutionRequest) as MaybePromise<ExecutionResult>,
        (result: ExecutionResult) => {
          if (result.errors?.length) {
            pushMappedContextBatchErrors(
              ctx,
              result.errors,
              [prep],
              false,
              mergeReturnsList,
              node.selectionSet,
            );
          }
          mergeGroupResult(prep, result.data?.[entry.fieldName]);
        },
        (err: unknown) => recordGroupRejection(prep, err),
      ),
    );
  }
  // Return null (not undefined) on sync completion so the caller does not
  // fall through to the non-context batch path.
  return handleMaybePromise(
    () => awaitMaybePromises(jobs),
    () => null,
  );
}

/**
 * Write the merge operation out once per context group with `_entities_N`
 * aliases and per-group copies of grouped variables (representations / context vars).
 */

export function writeContextAliasedDocument(
  document: DocumentNode,
  groupVariables: string[],
  groups: number,
): ContextAliasedDocument | null {
  let operation:
    Extract<(typeof document.definitions)[number], { kind: Kind.OPERATION_DEFINITION }> | undefined;
  const fragments: FragmentDefinitionNode[] = [];
  for (const definition of document.definitions) {
    if (definition.kind === Kind.OPERATION_DEFINITION && !operation) {
      operation = definition;
    } else if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.push(definition);
    } else if (definition.kind !== Kind.OPERATION_DEFINITION) {
      return null;
    }
  }
  if (!operation || operation.directives?.length) {
    return null;
  }

  const groupedVariables = new Set<string>();
  const sharedDefinitions: VariableDefinitionNode[] = [];
  const groupedDefinitions: VariableDefinitionNode[] = [];
  for (const definition of operation.variableDefinitions ?? []) {
    const name = definition.variable.name.value;
    if (groupVariables.includes(name)) {
      groupedVariables.add(name);
      groupedDefinitions.push(definition);
    } else {
      sharedDefinitions.push(definition);
    }
  }
  if (!groupedDefinitions.length) {
    return null;
  }

  const fields: FieldNode[] = [];
  for (const selection of operation.selectionSet.selections) {
    if (selection.kind !== Kind.FIELD) {
      return null;
    }
    fields.push(selection);
  }
  const responseKeys = fields.map(field => field.alias?.value ?? field.name.value);
  const fragmentNames = new Set(fragments.map(fragment => fragment.name.value));
  // Client / pre-existing vars in this operation — avoid `${base}_${group}` clashes.
  const reservedVarNames = new Set(
    (operation.variableDefinitions ?? []).map(d => d.variable.name.value),
  );

  const variableDefinitions = [...sharedDefinitions];
  const selections: FieldNode[] = [];
  const groupFragments: FragmentDefinitionNode[] = [];
  for (let group = 0; group < groups; group++) {
    const fieldSuffix = (name: string) => `${name}_${group}`;
    const varSuffix = (name: string) => aliasedGroupVarName(name, group, reservedVarNames);
    const rename = <T extends ASTNode>(node: T): T =>
      visit(node, {
        Variable: variable =>
          groupedVariables.has(variable.name.value)
            ? {
                ...variable,
                name: { ...variable.name, value: varSuffix(variable.name.value) },
              }
            : undefined,
        FragmentSpread: spread =>
          fragmentNames.has(spread.name.value)
            ? {
                ...spread,
                name: { ...spread.name, value: fieldSuffix(spread.name.value) },
              }
            : undefined,
      });
    variableDefinitions.push(...groupedDefinitions.map(rename));
    fields.forEach((field, i) => {
      selections.push(
        rename({
          ...field,
          alias: { kind: Kind.NAME, value: fieldSuffix(responseKeys[i]!) },
        }),
      );
    });
    groupFragments.push(
      ...fragments.map(fragment =>
        rename({
          ...fragment,
          name: { ...fragment.name, value: fieldSuffix(fragment.name.value) },
        }),
      ),
    );
  }

  return {
    document: {
      ...document,
      definitions: [
        {
          ...operation,
          variableDefinitions,
          selectionSet: { ...operation.selectionSet, selections },
        },
        ...groupFragments,
      ],
    },
    responseKeys,
    groupedVariables,
    reservedVarNames,
  };
}

/**
 * Group-suffixed variable name that avoids every reserved client/generated
 * name, including the `__mesh_` fallback itself. Pure so document rewrite and
 * variable remap stay aligned.
 */

export function aliasedGroupVarName(
  base: string,
  group: number,
  reserved: ReadonlySet<string>,
): string {
  let n = 0;
  while (true) {
    const candidate =
      n === 0
        ? `${base}_${group}`
        : n === 1
          ? `__mesh_${base}_${group}`
          : `__mesh_${base}_${group}_${n - 1}`;
    n++;
    if (!reserved.has(candidate)) {
      return candidate;
    }
  }
}

export function splitGroup(name: string): [string, number] | null {
  const match = /^(.+)_(\d+)$/.exec(name);
  return match ? [match[1]!, Number(match[2])] : null;
}

export function renameGroupVariables(
  variables: Record<string, unknown>,
  groupedVariables: Set<string>,
  group: number,
  reservedVarNames: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  const renamed: Record<string, unknown> = Object.create(null);
  for (const [name, value] of Object.entries(variables)) {
    renamed[
      groupedVariables.has(name) ? aliasedGroupVarName(name, group, reservedVarNames) : name
    ] = value;
  }
  return renamed;
}

/**
 * Map a subgraph entity Error onto each affected gateway response path.
 * Deduplicated representations emit one relocated error per parent position.
 * Pathless failures expand onto each selected leaf response key (including
 * aliases) so clients can identify which contextual fields failed.
 */

export function pushContextEntityError(
  ctx: BackboneExecutionContext,
  entityResult: Error,
  item: ContextLocatedEntity,
  selectionSet?: SelectionSetNode,
): void {
  const runtimeTypeName =
    typeof item.entity?.__typename === 'string' ? item.entity.__typename : undefined;
  const leaves = selectionSet
    ? leafResponseKeysFromSelection(selectionSet, ctx.schema, runtimeTypeName)
    : [];
  const expandOntoLeaves = (error: GraphQLError) => {
    if (leaves.length) {
      for (const leaf of leaves) {
        ctx.errors.push(relocatedError(error, [...item.gatewayPath, leaf]));
      }
      return;
    }
    ctx.errors.push(relocatedError(error, [...item.gatewayPath]));
  };

  if (isGraphQLErrorLike(entityResult)) {
    const rest =
      entityResult.path?.length && typeof entityResult.path[1] === 'number'
        ? entityResult.path.slice(2)
        : (entityResult.path?.slice(1) ?? []);
    if (rest.length) {
      // Preserve subgraph child suffix (field / nested path).
      ctx.errors.push(relocatedError(entityResult, [...item.gatewayPath, ...rest]));
      return;
    }
    expandOntoLeaves(entityResult);
    return;
  }
  // Pathless executor rejections (e.g. `new Error('connection reset')`).
  expandOntoLeaves(new GraphQLError(entityResult.message, { originalError: entityResult }));
}

/**
 * Map `_entities[i].…` (or aliased merge-field) errors onto public response
 * paths via each group's entity→parent mapping. When `concatenated`, path[1]
 * indexes the joined payload across prepared groups.
 *
 * Singleton merge fields (`localeById(id:): Locale`) return errors as
 * `["localeById", …suffix]` with no numeric index — remap onto every parent
 * for that single key, preserving the suffix. Identification uses the known
 * merge return shape (`mergeReturnsList`), not key counts alone.
 */

export function pushMappedContextBatchErrors(
  ctx: BackboneExecutionContext,
  errors: readonly GraphQLError[],
  prepared: ContextGroupPrep[],
  concatenated: boolean,
  mergeReturnsList: boolean,
  selectionSet?: SelectionSetNode,
): void {
  const relocateToParents = (
    error: GraphQLError,
    items: ContextLocatedEntity[],
    suffix: ReadonlyArray<string | number>,
  ) => {
    for (const item of items) {
      if (suffix.length) {
        ctx.errors.push(relocatedError(error, [...item.gatewayPath, ...suffix]));
        continue;
      }
      // Pathless / merge-root-only: expand onto each selected leaf response key
      // (including aliases) so clients can identify the failed field. Filter
      // typed fragments by this parent's runtime type so a covering Book/Movie
      // Fetch does not report Book-only leaves on a Movie parent.
      const runtimeTypeName =
        typeof item.entity?.__typename === 'string' ? item.entity.__typename : undefined;
      const leaves = selectionSet
        ? leafResponseKeysFromSelection(selectionSet, ctx.schema, runtimeTypeName)
        : [];
      if (leaves.length) {
        for (const leaf of leaves) {
          ctx.errors.push(relocatedError(error, [...item.gatewayPath, leaf]));
        }
      } else {
        ctx.errors.push(relocatedError(error, [...item.gatewayPath]));
      }
    }
  };

  for (const error of errors) {
    const path = error.path;
    if (!path?.length) {
      // Truly pathless GraphQL errors — expand onto submitted parents' leaves.
      const submitted: ContextLocatedEntity[] = [];
      for (const prep of prepared) {
        for (let i = 0; i < prep.items.length; i++) {
          if (prep.parentKeyIndex[i]! < 0) {
            continue;
          }
          submitted.push(prep.items[i]!);
        }
      }
      if (submitted.length) {
        relocateToParents(error, submitted, []);
      } else {
        ctx.errors.push(error);
      }
      continue;
    }
    // No list index at path[1]: singleton child path, or list-root failure.
    if (typeof path[1] !== 'number') {
      if (!mergeReturnsList) {
        // Singleton: ["localeById", "label"] → every parent for the single key.
        let mappedSingleton = false;
        for (const prep of prepared) {
          if (!prep.items.length) {
            continue;
          }
          relocateToParents(error, prep.items, path.slice(1));
          mappedSingleton = true;
        }
        if (!mappedSingleton) {
          ctx.errors.push(error);
        }
        continue;
      }
      // List merge root failure: only parents whose keys were submitted.
      const submitted: ContextLocatedEntity[] = [];
      for (const prep of prepared) {
        for (let i = 0; i < prep.items.length; i++) {
          if (prep.parentKeyIndex[i]! < 0) {
            continue;
          }
          submitted.push(prep.items[i]!);
        }
      }
      if (submitted.length) {
        relocateToParents(error, submitted, path.slice(1));
      } else {
        ctx.errors.push(error);
      }
      continue;
    }
    const keyIndex = path[1];
    let offset = 0;
    let mapped = false;
    for (const prep of prepared) {
      const end = offset + prep.keys.length;
      const inGroup = concatenated
        ? keyIndex >= offset && keyIndex < end
        : keyIndex >= 0 && keyIndex < prep.keys.length;
      if (!inGroup) {
        if (concatenated) {
          offset = end;
        }
        continue;
      }
      const localIndex = concatenated ? keyIndex - offset : keyIndex;
      const matched: ContextLocatedEntity[] = [];
      for (let i = 0; i < prep.items.length; i++) {
        if (prep.parentKeyIndex[i] !== localIndex) {
          continue;
        }
        matched.push(prep.items[i]!);
      }
      if (matched.length) {
        relocateToParents(error, matched, path.slice(2));
        mapped = true;
      }
      break;
    }
    if (!mapped) {
      ctx.errors.push(error);
    }
  }
}

export function unaliasContextResult(
  result: ExecutionResult,
  responseKeys: string[],
  counts: number[][],
): ExecutionResult {
  const groups = counts[0]?.length ?? 0;
  const offsets = counts.map(keyCounts => {
    const keyOffsets = [0];
    for (const count of keyCounts) {
      keyOffsets.push(keyOffsets[keyOffsets.length - 1]! + count);
    }
    return keyOffsets;
  });
  const parseResponseKey = (alias: unknown) => {
    const split = typeof alias === 'string' ? splitGroup(alias) : null;
    const key = split ? responseKeys.indexOf(split[0]) : -1;
    return split && key !== -1 && split[1] < groups ? { key, group: split[1] } : null;
  };

  let data = result.data;
  if (data && typeof data === 'object') {
    const merged = offsets.map(keyOffsets => new Array(keyOffsets[groups]).fill(null));
    for (const [alias, value] of Object.entries(data)) {
      const parsed = parseResponseKey(alias);
      if (!parsed || !Array.isArray(value)) {
        continue;
      }
      const start = offsets[parsed.key]![parsed.group]!;
      const end = offsets[parsed.key]![parsed.group + 1]!;
      for (let i = 0; i < value.length && start + i < end; i++) {
        merged[parsed.key]![start + i] = value[i];
      }
    }
    data = Object.fromEntries(responseKeys.map((key, index) => [key, merged[index]]));
  }

  const errors = result.errors?.flatMap(error => {
    const parsed = parseResponseKey(error.path?.[0]);
    if (!parsed) {
      return [error];
    }
    const key = responseKeys[parsed.key]!;
    const start = offsets[parsed.key]![parsed.group]!;
    const end = offsets[parsed.key]![parsed.group + 1]!;
    const index = error.path![1];
    if (index === undefined) {
      if (start === end) {
        return [relocatedError(error, undefined)];
      }
      return Array.from({ length: end - start }, (_, i) => relocatedError(error, [key, start + i]));
    }
    if (typeof index !== 'number') {
      return [relocatedError(error, [key, ...error.path!.slice(1)])];
    }
    if (start + index >= end) {
      return [relocatedError(error, undefined)];
    }
    return [relocatedError(error, [key, start + index, ...error.path!.slice(2)])];
  });

  return { ...result, data, errors };
}

export function applyContextArgsToSelectionSet(
  selectionSet: SelectionSetNode,
  contextArguments: StitchContextArgument[],
  enclosingType?: string,
): SelectionSetNode {
  return {
    kind: Kind.SELECTION_SET,
    selections: selectionSet.selections.map(sel => {
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const on = sel.typeCondition?.name.value ?? enclosingType;
        return {
          ...sel,
          selectionSet: applyContextArgsToSelectionSet(sel.selectionSet, contextArguments, on),
        };
      }
      if (sel.kind !== Kind.FIELD) {
        return sel;
      }
      // One rewrite per fieldName+argName within this typed branch; aliases share.
      const fieldArgs: StitchContextArgument[] = [];
      for (const ca of contextArguments) {
        if (ca.fieldName !== sel.name.value) {
          continue;
        }
        if (
          ca.typeCondition != null &&
          enclosingType != null &&
          ca.typeCondition !== enclosingType
        ) {
          continue;
        }
        if (fieldArgs.some(existing => existing.argName === ca.argName)) {
          continue;
        }
        fieldArgs.push(ca);
      }
      if (!fieldArgs.length) {
        return sel;
      }
      const existingArgNames = new Set((sel.arguments ?? []).map(a => a.name.value));
      const extraArgs: ArgumentNode[] = [];
      for (const ca of fieldArgs) {
        if (existingArgNames.has(ca.argName)) {
          continue;
        }
        existingArgNames.add(ca.argName);
        extraArgs.push({
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: ca.argName },
          value: {
            kind: Kind.VARIABLE,
            name: { kind: Kind.NAME, value: ca.variableName },
          },
        });
      }
      if (!extraArgs.length) {
        return sel;
      }
      return {
        ...sel,
        arguments: [...(sel.arguments ?? []), ...extraArgs],
      };
    }),
  };
}

export function addContextVariableDefinitions(
  document: DocumentNode,
  contextArguments: StitchContextArgument[],
): DocumentNode {
  const op = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION);
  if (!op || op.kind !== Kind.OPERATION_DEFINITION) {
    return document;
  }
  // Only define variables referenced in the document (aliased fields share one
  // rewrite; unused `$__context_N` would fail subgraph validation).
  const used = new Set<string>();
  visit(document, {
    Variable(v) {
      used.add(v.name.value);
    },
  });
  const existing = new Set((op.variableDefinitions ?? []).map(v => v.variable.name.value));
  const extra: VariableDefinitionNode[] = contextArguments
    .filter(ca => used.has(ca.variableName) && !existing.has(ca.variableName))
    .map((ca): VariableDefinitionNode => ({
      kind: Kind.VARIABLE_DEFINITION,
      variable: {
        kind: Kind.VARIABLE,
        name: { kind: Kind.NAME, value: ca.variableName },
      },
      type: parseTypeString(ca.type),
    }));
  if (!extra.length) {
    return document;
  }
  return {
    kind: Kind.DOCUMENT,
    definitions: document.definitions.map(def => {
      if (def.kind !== Kind.OPERATION_DEFINITION) {
        return def;
      }
      return {
        ...def,
        variableDefinitions: [...(def.variableDefinitions ?? []), ...extra],
      };
    }),
  };
}

export function parseTypeString(typeStr: string): TypeNode {
  // Nullable named types are the common case for contextual args (composition
  // requires nullable). Non-null / list forms are rare but supported via parseType.
  return parseType(typeStr);
}
