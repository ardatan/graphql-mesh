import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  type FieldNode,
  type SelectionSetNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import {
  isMarkedPlannerStitchKeyInject,
  markScopedStitchKeyInject,
  mergeKeyResponseName,
} from '../../stitchKeyAlias.js';
import type { PlanDraftNode } from '../../types.js';
import { mergeKeyFieldNodesForType } from '../entityBoundary.js';
import type { PlanCtx } from '../resolveTo/deps.js';

type KeyClaim = { fieldName: string; responseName: string };

const contestedByType = new WeakMap<PlanCtx, Map<string, Map<string, Set<string>>>>();

/** Response name -> field names of merge keys that read that name on `typeName`. */
function contestedKeys(planCtx: PlanCtx, typeName: string): Map<string, Set<string>> {
  let byType = contestedByType.get(planCtx);
  if (byType == null) {
    byType = new Map();
    contestedByType.set(planCtx, byType);
  }
  const cached = byType.get(typeName);
  if (cached != null) {
    return cached;
  }
  const fieldsByResponse = new Map<string, Set<string>>();
  const addKey = (key: FieldNode) => {
    const responseName = mergeKeyResponseName(key);
    let fields = fieldsByResponse.get(responseName);
    if (fields == null) {
      fields = new Set();
      fieldsByResponse.set(responseName, fields);
    }
    fields.add(key.name.value);
  };
  for (const key of mergeKeyFieldNodesForType(typeName, planCtx.schema, planCtx.stitchingInfo)) {
    addKey(key);
  }
  // Multi entry-point configs store keys only in entryPointSelectionSets.
  const addEntryPointKeys = (name: string) => {
    const info = planCtx.stitchingInfo.mergedTypes[name];
    if (info?.entryPointSelectionSets == null) {
      return;
    }
    for (const selectionSets of info.entryPointSelectionSets.values()) {
      for (const selectionSet of selectionSets) {
        for (const sel of selectionSet.selections) {
          if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
            addKey(sel);
          }
        }
      }
    }
  };
  addEntryPointKeys(typeName);
  const type = planCtx.schema.getType(typeName);
  if (type != null && isAbstractType(type)) {
    for (const possible of planCtx.schema.getPossibleTypes(type)) {
      addEntryPointKeys(possible.name);
    }
  }
  const contested = new Map<string, Set<string>>();
  for (const [responseName, fields] of fieldsByResponse) {
    if (fields.size > 1) {
      contested.set(responseName, fields);
    }
  }
  byType.set(typeName, contested);
  return contested;
}

function visitFields(
  selectionSet: SelectionSetNode,
  typeName: string,
  planCtx: PlanCtx,
  seen: Set<string>,
  onField: (field: FieldNode, typeName: string) => void,
): void {
  const schema = planCtx.schema;
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      onField(sel, typeName);
      if (sel.selectionSet != null) {
        const parent = schema.getType(typeName);
        const fieldDef =
          parent != null && (isObjectType(parent) || isInterfaceType(parent))
            ? parent.getFields()[sel.name.value]
            : undefined;
        const childType = fieldDef != null ? getNamedType(fieldDef.type).name : typeName;
        visitFields(sel.selectionSet, childType, planCtx, seen, onField);
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      visitFields(
        sel.selectionSet,
        sel.typeCondition?.name.value ?? typeName,
        planCtx,
        seen,
        onField,
      );
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const name = sel.name.value;
      if (seen.has(name)) {
        continue;
      }
      const fragment = planCtx.fragments[name];
      if (fragment == null) {
        continue;
      }
      seen.add(name);
      visitFields(fragment.selectionSet, fragment.typeCondition.name.value, planCtx, seen, onField);
    }
  }
}

function markSelection(selectionSet: SelectionSetNode, typeName: string, planCtx: PlanCtx): void {
  visitFields(selectionSet, typeName, planCtx, new Set(), (field, ownerType) => {
    if (!isMarkedPlannerStitchKeyInject(field)) {
      return;
    }
    const contested = contestedKeys(planCtx, ownerType).get(mergeKeyResponseName(field));
    if (contested?.has(field.name.value)) {
      markScopedStitchKeyInject(field);
    }
  });
}

function forEachFetchSelection(
  node: PlanDraftNode,
  planCtx: PlanCtx,
  visit: (selectionSet: SelectionSetNode, typeName: string, subschema: Subschema) => void,
): void {
  switch (node.kind) {
    case 'Sequence':
    case 'Parallel':
      for (const child of node.nodes) {
        forEachFetchSelection(child, planCtx, visit);
      }
      return;
    case 'Condition':
      if (node.ifClause) {
        forEachFetchSelection(node.ifClause, planCtx, visit);
      }
      if (node.elseClause) {
        forEachFetchSelection(node.elseClause, planCtx, visit);
      }
      return;
    case 'Fetch': {
      const rootType = getDefinedRootType(planCtx.schema, planCtx.operation.operation);
      const roots = node.rootFields ?? (node.rootField != null ? [node.rootField] : []);
      if (roots.length) {
        for (const field of roots) {
          if (field.selectionSet != null) {
            const fieldDef = rootType.getFields()[field.name.value];
            const typeName = fieldDef != null ? getNamedType(fieldDef.type).name : rootType.name;
            visit(field.selectionSet, typeName, node.subschema);
          }
        }
      } else if (node.entityTypeName != null) {
        visit(node.selectionSet, node.entityTypeName, node.subschema);
      }
      if (node.continue) {
        forEachFetchSelection(node.continue, planCtx, visit);
      }
      return;
    }
    case 'BatchFetch':
      for (const alias of node.aliases) {
        visit(alias.selectionSet, alias.entityTypeName, node.subschema);
      }
      if (node.continue) {
        forEachFetchSelection(node.continue, planCtx, visit);
      }
      break;
    case 'Island':
    case 'Subscription':
      if (node.continue) {
        forEachFetchSelection(node.continue, planCtx, visit);
      }
      break;
    default:
      break;
  }
}

function keysOfSubschema(planCtx: PlanCtx, typeName: string, subschema: Subschema): KeyClaim[] {
  const merged = planCtx.stitchingInfo.mergedTypes[typeName];
  if (merged == null) {
    return [];
  }
  const claims: KeyClaim[] = [];
  const add = (selectionSet: SelectionSetNode | undefined) => {
    if (selectionSet == null) {
      return;
    }
    for (const sel of selectionSet.selections) {
      if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
        claims.push({
          fieldName: sel.name.value,
          responseName: sel.alias?.value ?? sel.name.value,
        });
      }
    }
  };
  add(merged.selectionSets.get(subschema));
  for (const selectionSet of merged.entryPointSelectionSets?.get(subschema) ?? []) {
    add(selectionSet);
  }
  return claims;
}

function supplierNames(
  planCtx: PlanCtx,
  typeName: string,
  claim: KeyClaim,
  selections: ReadonlyArray<{ selectionSet: SelectionSetNode; typeName: string }>,
): Set<string> {
  const names = new Set<string>();
  for (const selection of selections) {
    visitFields(selection.selectionSet, selection.typeName, planCtx, new Set(), (field, owner) => {
      if (
        owner === typeName &&
        field.name.value === claim.fieldName &&
        mergeKeyResponseName(field) === claim.responseName
      ) {
        names.add(field.alias?.value ?? field.name.value);
      }
    });
  }
  return names;
}

function remapsForFetch(
  planCtx: PlanCtx,
  typeName: string,
  subschema: Subschema,
  selections: ReadonlyArray<{ selectionSet: SelectionSetNode; typeName: string }>,
): Record<string, string> | undefined {
  const contested = contestedKeys(planCtx, typeName);
  if (!contested.size) {
    return undefined;
  }
  const remaps: Record<string, string> = Object.create(null);
  for (const claim of keysOfSubschema(planCtx, typeName, subschema)) {
    if (!contested.get(claim.responseName)?.has(claim.fieldName)) {
      continue;
    }
    const names = supplierNames(planCtx, typeName, claim, selections);
    if (names.size !== 1) {
      continue;
    }
    const actual = [...names][0]!;
    if (actual !== claim.responseName) {
      remaps[claim.responseName] = actual;
    }
  }
  return Object.keys(remaps).length ? remaps : undefined;
}

function mergeRemaps(
  current: Record<string, string> | undefined,
  extra: Record<string, string>,
): Record<string, string> {
  if (current == null) {
    return extra;
  }
  const merged: Record<string, string> = { ...current };
  for (const [name, alias] of Object.entries(extra)) {
    if (merged[name] != null && merged[name] !== alias) {
      delete merged[name];
      continue;
    }
    merged[name] = alias;
  }
  return merged;
}

/**
 * Two merge keys can share a response name and read different fields.
 * Keep each isolated value on its own alias, and let the owning entity fetch
 * remap the name that fetch's callback reads.
 */
export function stampContestedMergeKeyRemaps(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const selections: Array<{ selectionSet: SelectionSetNode; typeName: string }> = [];
  forEachFetchSelection(root, planCtx, (selectionSet, typeName) => {
    markSelection(selectionSet, typeName, planCtx);
    selections.push({ selectionSet, typeName });
  });

  const stampFetch = <
    T extends {
      entityTypeName?: string;
      dependencyRemaps?: Record<string, string>;
      dependencyRemapsByScope?: ReadonlyArray<{ remaps: Record<string, string> }>;
      reuseSelection?: unknown;
    },
  >(
    node: T,
    subschema: Subschema,
  ): T => {
    if (node.entityTypeName == null) {
      return node;
    }
    const extra = remapsForFetch(planCtx, node.entityTypeName, subschema, selections);
    if (extra == null) {
      return node;
    }
    if (node.dependencyRemapsByScope != null) {
      return {
        ...node,
        dependencyRemapsByScope: node.dependencyRemapsByScope.map(scope => ({
          ...scope,
          remaps: mergeRemaps(scope.remaps, extra),
        })),
        reuseSelection: undefined,
      };
    }
    return {
      ...node,
      dependencyRemaps: mergeRemaps(node.dependencyRemaps, extra),
      reuseSelection: undefined,
    };
  };

  const stamp = (node: PlanDraftNode): PlanDraftNode => {
    switch (node.kind) {
      case 'Sequence':
      case 'Parallel':
        return { kind: node.kind, nodes: node.nodes.map(stamp) };
      case 'Condition':
        return {
          ...node,
          ifClause: node.ifClause ? stamp(node.ifClause) : undefined,
          elseClause: node.elseClause ? stamp(node.elseClause) : undefined,
        };
      case 'Fetch': {
        const next = node.continue ? { ...node, continue: stamp(node.continue) } : node;
        return next.entityTypeName ? stampFetch(next, next.subschema) : next;
      }
      case 'BatchFetch':
        return {
          ...node,
          aliases: node.aliases.map(alias => stampFetch(alias, node.subschema)),
          continue: node.continue ? stamp(node.continue) : undefined,
        };
      case 'Island':
      case 'Subscription':
        return node.continue ? { ...node, continue: stamp(node.continue) } : node;
      default:
        return node;
    }
  };
  return stamp(root);
}
