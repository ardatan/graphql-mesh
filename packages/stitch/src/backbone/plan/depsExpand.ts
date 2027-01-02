import {
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { EMPTY_FRAGMENTS } from '../types.js';
import { fieldAvailableOnSubschema } from './ownership.js';
import {
  ensureResolveToKeyFieldDeps,
  isolateResolveToDepAgainstSelection,
  planFieldNodesByField,
} from './resolveTo/deps.js';
import type { PlanCtx } from './resolveTo/deps.js';
import { fieldNodeKey } from './selection/fieldNodeKey.js';
import { mergeFieldNodes } from './selection/mergeFieldNodes.js';

export function expandFieldDependencies(
  planCtx: PlanCtx,
  typeName: string,
  fieldNodes: FieldNode[],
): FieldNode[] {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  const fragments = planCtx.fragments;
  ensureResolveToKeyFieldDeps(planCtx, typeName, fieldNodes, new Set());
  const fieldNodesByField = planFieldNodesByField(planCtx)?.[typeName];
  if (!fieldNodesByField) {
    return fieldNodes;
  }

  const result: FieldNode[] = [...fieldNodes];
  const addedIndexByKey = new Map<string, number>();
  const seen = new Set(fieldNodes.map(fieldNodeKey));
  const queue = [...fieldNodes];
  const responseKeys = new Set(fieldNodes.map(f => f.alias?.value ?? f.name.value));
  // Reuse the first isolated alias for the same original dependency within this
  // expansion so two owners requiring the same conflicting dep do not stamp a
  // second alias onto the root selection.
  const isolatedByDepKey = new Map<string, FieldNode>();

  while (queue.length) {
    const field = queue.shift()!;
    const deps = fieldNodesByField[field.name.value];
    if (!deps?.length) {
      continue;
    }
    for (const dep of deps) {
      let toAdd = dep;
      const responseKey = toAdd.alias?.value ?? toAdd.name.value;
      const conflict = result.find(
        f =>
          (f.alias?.value ?? f.name.value) === responseKey &&
          fieldNodeKey(f) !== fieldNodeKey(toAdd),
      );
      // Isolate whenever response keys collide with different field identity —
      // including composite required selections whose args differ from the
      // client field (profile(lang:"tr") vs profile(lang:"en")).
      if (conflict) {
        const depKey = fieldNodeKey(dep);
        const cached = isolatedByDepKey.get(depKey);
        if (cached) {
          toAdd = cached;
        } else {
          toAdd = isolateResolveToDepAgainstSelection(planCtx, typeName, toAdd, responseKeys);
          isolatedByDepKey.set(depKey, toAdd);
        }
      }
      const key = fieldNodeKey(toAdd);
      if (seen.has(key)) {
        // `maker { name }` for one field and `maker { code }` for another.
        const addedIndex = addedIndexByKey.get(key);
        if (addedIndex != null && toAdd.selectionSet) {
          result[addedIndex] = mergeFieldNodes(result[addedIndex]!, toAdd);
        }
        continue;
      }
      seen.add(key);
      addedIndexByKey.set(key, result.length);
      responseKeys.add(toAdd.alias?.value ?? toAdd.name.value);
      result.push(toAdd);
      queue.push(toAdd);
    }
  }

  return result;
}

/**
 * Merge-key selections (usually `{ id }`) required on the parent before an
 * entity Fetch can build representations.
 */
export function mergeKeySelectionsForType(
  mergedTypeInfo: NonNullable<StitchingInfo['mergedTypes'][string]>,
  owner: Subschema,
  typeName: string,
  alreadyCovered: ReadonlySet<string>,
): SelectionNode[] {
  const keys: SelectionNode[] = [];
  const seen = new Set<string>();
  const addFrom = (selectionSet: SelectionSetNode | undefined) => {
    if (!selectionSet) {
      return;
    }
    for (const sel of selectionSet.selections) {
      if (sel.kind !== Kind.FIELD) {
        continue;
      }
      const name = sel.name.value;
      const responseName = sel.alias?.value ?? name;
      if (
        name === '__typename' ||
        alreadyCovered.has(responseName) ||
        seen.has(responseName) ||
        !fieldAvailableOnSubschema(owner, typeName, name)
      ) {
        continue;
      }
      seen.add(responseName);
      keys.push(sel);
    }
  };
  for (const selectionSet of mergedTypeInfo.selectionSets.values()) {
    addFrom(selectionSet);
  }
  if (mergedTypeInfo.entryPointSelectionSets) {
    for (const sels of mergedTypeInfo.entryPointSelectionSets.values()) {
      for (const selectionSet of sels) {
        addFrom(selectionSet);
      }
    }
  }
  // Federation entities always key on `id` when present on the interface object.
  if (
    !alreadyCovered.has('id') &&
    !seen.has('id') &&
    fieldAvailableOnSubschema(owner, typeName, 'id')
  ) {
    keys.push({
      kind: Kind.FIELD,
      name: { kind: Kind.NAME, value: 'id' },
    });
  }
  return keys;
}
