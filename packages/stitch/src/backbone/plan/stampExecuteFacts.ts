import {
  isInterfaceType,
  isObjectType,
  Kind,
  type FieldNode,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import type { PathSegment, PlanDraftNode } from '../types.js';
import { templatesNeedFieldArgs } from './resolveTo/arg/index.js';
import type { PlanCtx } from './resolveTo/deps.js';
import { resolveToJsonSelectionsNeedFieldArgs } from './resolveTo/jsonSelection/index.js';
import { mergeKeyNamesFromSelection } from './selection/mergeKeys.js';
import { collectUsedVariableNames } from './selection/usedVariables.js';

/** Leaf-only: scalar/enum fields, optional inline fragments, no field args. */
export function isLeafOnlySelection(selectionSet: SelectionSetNode): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (!sel.selectionSet || !isLeafOnlySelection(sel.selectionSet)) {
        return false;
      }
      continue;
    }
    if (sel.kind !== Kind.FIELD) {
      return false;
    }
    if (sel.name.value === '__typename') {
      continue;
    }
    if (sel.selectionSet || sel.arguments?.length) {
      return false;
    }
  }
  return true;
}

function usedNames(
  node: Parameters<typeof collectUsedVariableNames>[0],
): readonly string[] | undefined {
  const names = collectUsedVariableNames(node);
  return names.size === 0 ? undefined : [...names];
}

function selectedNames(selectionSet: SelectionSetNode): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
      const name = sel.name.value;
      if (seen.has(name)) {
        continue;
      }
      seen.add(name);
      names.push(name);
    }
  }
  return names;
}

function rootTopKeys(selectionSet: SelectionSetNode | undefined): string[] | undefined {
  const selections = selectionSet?.selections;
  if (selections == null || selections.length === 0) {
    return undefined;
  }
  const names: string[] = [];
  for (const sel of selections) {
    if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
      names.push(sel.alias?.value ?? sel.name.value);
    }
  }
  return names.length === 0 ? undefined : names;
}

function flattenPathsKey(flattenPaths: PathSegment[][] | undefined): string {
  return flattenPaths == null ? 'null' : JSON.stringify(flattenPaths);
}

function mergeKeysFor(
  planCtx: PlanCtx,
  subschema: Extract<PlanDraftNode, { kind: 'Fetch' }>['subschema'],
  entityTypeName: string | undefined,
): {
  mergeKeyNames: string[] | undefined;
  allMergeKeyNames: string[] | undefined;
} {
  if (entityTypeName == null) {
    return { mergeKeyNames: undefined, allMergeKeyNames: undefined };
  }
  const merged = planCtx.stitchingInfo.mergedTypes[entityTypeName];
  const mergeKeyNames = mergeKeyNamesFromSelection(merged?.selectionSets.get(subschema));
  const all = new Set<string>();
  if (merged != null) {
    for (const selectionSet of merged.selectionSets.values()) {
      for (const name of mergeKeyNamesFromSelection(selectionSet)) {
        all.add(name);
      }
    }
  }
  return {
    mergeKeyNames: mergeKeyNames.length === 0 ? undefined : mergeKeyNames,
    allMergeKeyNames: all.size === 0 ? undefined : [...all],
  };
}

/**
 * True when execute must call `getArgumentValues`: AST carries args, or the
 * schema field has an argument default that graphql-js would fill in.
 */
export function fieldNeedsArgumentValues(
  schema: GraphQLSchema,
  parentTypeName: string,
  fieldNode: FieldNode,
): boolean {
  if (fieldNode.arguments?.length) {
    return true;
  }
  const parent = schema.getType(parentTypeName);
  if (parent == null || (!isObjectType(parent) && !isInterfaceType(parent))) {
    return false;
  }
  const field = parent.getFields()[fieldNode.name.value];
  if (field?.args == null || field.args.length === 0) {
    return false;
  }
  for (const arg of field.args) {
    // GraphQL 17 prefers `arg.default` ({ value } | { literal }); defaultValue
    // remains during the deprecation window. GraphQL 16 typings omit `default`.
    const gql17Default = (arg as { default?: unknown }).default;
    if (arg.defaultValue !== undefined || gql17Default != null) {
      return true;
    }
  }
  return false;
}

function resolveToNeedsFieldArgs(
  write: NonNullable<Extract<PlanDraftNode, { kind: 'Fetch' }>['resolveToWrite']>,
): boolean {
  if (write.argsFromFieldArgs != null && Object.keys(write.argsFromFieldArgs).length > 0) {
    return true;
  }
  if (templatesNeedFieldArgs(write.sourceArgTemplates)) {
    return true;
  }
  return resolveToJsonSelectionsNeedFieldArgs(write.sourceArgsJsonSelection, write.resultSelection);
}

function resolveToBatchNeedsFieldArgs(
  batch: NonNullable<Extract<PlanDraftNode, { kind: 'BatchFetch' }>['resolveToBatch']>,
): boolean {
  if (templatesNeedFieldArgs(batch.additionalArgTemplates)) {
    return true;
  }
  return resolveToJsonSelectionsNeedFieldArgs(
    batch.sourceArgsJsonSelection,
    batch.additionalArgsJsonSelection,
    batch.resultSelection,
  );
}

/**
 * Stamp facts execute used to recompute from node AST: used variable names,
 * leaf-only selections, merge-key field names, and arg/variable fast-path flags.
 * Runs after coalesce.
 */
export function stampExecuteFacts(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return { kind: root.kind, nodes: root.nodes.map(node => stampExecuteFacts(node, planCtx)) };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause ? stampExecuteFacts(root.ifClause, planCtx) : undefined,
      elseClause: root.elseClause ? stampExecuteFacts(root.elseClause, planCtx) : undefined,
    };
  }
  if (root.kind === 'Island') {
    return {
      ...root,
      usedVariableNames: usedNames(root.fieldNode),
      needsArgumentValues: fieldNeedsArgumentValues(
        planCtx.schema,
        root.parentTypeName,
        root.fieldNode,
      ),
      continue: root.continue ? stampExecuteFacts(root.continue, planCtx) : undefined,
    };
  }
  if (root.kind === 'Subscription') {
    return {
      ...root,
      needsArgumentValues: fieldNeedsArgumentValues(
        planCtx.schema,
        root.parentTypeName,
        root.fieldNode,
      ),
      continue: root.continue ? stampExecuteFacts(root.continue, planCtx) : undefined,
    };
  }
  if (root.kind === 'Fetch') {
    const clientFieldNode = root.resolveToWrite?.clientFieldNode;
    const resolveToWrite =
      root.resolveToWrite == null
        ? undefined
        : {
            ...root.resolveToWrite,
            usedVariableNames: clientFieldNode ? usedNames(clientFieldNode) : undefined,
            needsFieldArgs: resolveToNeedsFieldArgs(root.resolveToWrite),
          };
    const keys = mergeKeysFor(planCtx, root.subschema, root.entityTypeName);
    const rootField = root.rootField;
    const rootTypeName =
      planCtx.operation.operation === 'mutation'
        ? (planCtx.schema.getMutationType()?.name ?? 'Mutation')
        : planCtx.operation.operation === 'subscription'
          ? (planCtx.schema.getSubscriptionType()?.name ?? 'Subscription')
          : (planCtx.schema.getQueryType()?.name ?? 'Query');
    return {
      ...root,
      leafOnly: root.entityTypeName ? isLeafOnlySelection(root.selectionSet) : root.leafOnly,
      selectedFieldNames: selectedNames(root.selectionSet),
      rootTopResponseKeys: rootTopKeys(rootField?.selectionSet),
      entityPathKey: root.entityTypeName != null ? flattenPathsKey(root.flattenPaths) : undefined,
      usedVariableNames: clientFieldNode ? usedNames(clientFieldNode) : root.usedVariableNames,
      mergeKeyNames: keys.mergeKeyNames,
      allMergeKeyNames: keys.allMergeKeyNames,
      needsArgumentValues:
        rootField != null
          ? root.rootFields?.length
            ? root.rootFields.some(field =>
                fieldNeedsArgumentValues(planCtx.schema, rootTypeName, field),
              )
            : fieldNeedsArgumentValues(planCtx.schema, rootTypeName, rootField)
          : undefined,
      resolveToWrite,
      continue: root.continue ? stampExecuteFacts(root.continue, planCtx) : undefined,
    };
  }
  if (root.kind === 'BatchFetch') {
    const clientFieldNode = root.resolveToBatch?.clientFieldNode;
    return {
      ...root,
      aliases: root.aliases.map(alias => {
        const keys = mergeKeysFor(planCtx, root.subschema, alias.entityTypeName);
        return {
          ...alias,
          leafOnly: isLeafOnlySelection(alias.selectionSet),
          mergeKeyNames: keys.mergeKeyNames,
          allMergeKeyNames: keys.allMergeKeyNames,
        };
      }),
      resolveToBatch:
        root.resolveToBatch == null
          ? undefined
          : {
              ...root.resolveToBatch,
              usedVariableNames: clientFieldNode
                ? usedNames(clientFieldNode)
                : root.resolveToBatch.usedVariableNames,
              needsFieldArgs: resolveToBatchNeedsFieldArgs(root.resolveToBatch),
            },
      continue: root.continue ? stampExecuteFacts(root.continue, planCtx) : undefined,
    };
  }
  return root;
}
