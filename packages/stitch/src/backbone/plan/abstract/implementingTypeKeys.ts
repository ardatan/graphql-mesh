import {
  isInterfaceType,
  Kind,
  type DirectiveNode,
  type FieldNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { filterSelectionTreeForSubschema } from '../depsExpandMore.js';
import { selectionCovers } from '../optimize/annotateCore.js';
import { fieldAvailableOnSubschema } from '../ownership.js';
import { isolateResolveToDepAgainstSelection, planFieldNodesByField } from '../resolveTo/deps.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import {
  compatibleKey,
  fieldsConflict,
  fieldsOnType,
  hasArgumentsDeep,
  responseNameOf,
} from '../selection/conflicts.js';
import { fieldNodeKey } from '../selection/fieldNodeKey.js';
import { mergeFieldNodes } from '../selection/mergeFieldNodes.js';
import { isSkipOrIncludeDirective } from '../selection/mergeFieldsOccupancy.js';
import {
  mergeKeyFieldForInjection,
  wrapFieldWithSkipIncludeGates,
} from '../selection/mergeKeyInject.js';
import { collectObjectResponseKeys } from '../selection/responseKeys.js';
import { selectionSetHasUnaliasedField } from '../selection/selectionSetHas.js';
import { selectionSetOf } from '../selection/setBasics.js';
import { skipIncludeGatesOf } from '../selection/skipIncludeDeep.js';
import { skipIncludeGateKey } from '../selection/skipIncludeStamp.js';
import { concretesOnSubschema } from './expandHelpers.js';

/** A key under `@skip` or `@include` may be absent at run time, so it covers nothing. */
function unconditionalSelections(selectionSet: SelectionSetNode): SelectionSetNode {
  const selections: SelectionNode[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.directives?.some(isSkipOrIncludeDirective)) {
      continue;
    }
    selections.push(
      sel.kind === Kind.INLINE_FRAGMENT
        ? { ...sel, selectionSet: unconditionalSelections(sel.selectionSet) }
        : sel,
    );
  }
  return selectionSetOf(selections);
}

function withGates(field: FieldNode, gates: readonly DirectiveNode[]): FieldNode {
  return { ...field, directives: [...(field.directives ?? []), ...gates] };
}

function withoutGates(field: FieldNode): FieldNode {
  return { ...field, directives: field.directives?.filter(d => !isSkipOrIncludeDirective(d)) };
}

function dependencyCovers(have: FieldNode, needed: FieldNode, planCtx: PlanCtx): boolean {
  return (
    !needed.selectionSet ||
    (!!have.selectionSet &&
      selectionCovers(have.selectionSet, needed.selectionSet) &&
      !fieldsConflict(have, needed, planCtx.schema, planCtx.fragments))
  );
}

/**
 * Keys and `@requires` inputs that `subschema` must return so that another subgraph can resolve
 * `fields`, which were selected on the interface `interfaceName`.
 *
 * Dependencies are stored per object type, so a lookup by interface name finds none. When every
 * implementing type needs the same plain field and the interface declares it, one field on the
 * interface is enough. Otherwise only the types that need a field get a `... on Type` selection.
 *
 * A key needed only by fields under `@skip` / `@include` gets the same condition, so that the
 * follow-up fetch has nothing to look up when the client did not ask for those fields.
 *
 * `selected` holds what `subschema` already returns. `clientSelectionSet` also has the fields it
 * lacks, whose response names an injected key must not take (`{ id: title }`).
 */
export function implementingTypeKeySelections(
  subschema: Subschema,
  interfaceName: string,
  fields: readonly FieldNode[],
  selected: readonly SelectionNode[],
  clientSelectionSet: SelectionSetNode,
  planCtx: PlanCtx,
): SelectionNode[] {
  if (!fields.length) {
    return [];
  }
  const depsByType = planFieldNodesByField(planCtx);
  if (!depsByType) {
    return [];
  }
  const { schema, fragments } = planCtx;
  const present = unconditionalSelections(selectionSetOf(selected));
  const occupied = selectionSetOf([...selected, ...clientSelectionSet.selections]);
  // Unconditional fields first, so that their keys make conditional copies unnecessary.
  const orderedFields = [...fields].sort(
    (a, b) => skipIncludeGatesOf(a).length - skipIncludeGatesOf(b).length,
  );
  const implementingTypes = concretesOnSubschema(subschema, interfaceName, schema);
  const missingByType = new Map<string, Map<string, FieldNode>>();
  const typesPerDep = new Map<string, number>();

  for (const { name: typeName } of implementingTypes) {
    const missing = new Map<string, FieldNode>();
    for (const field of orderedFields) {
      const fieldName = field.name.value;
      const gates = skipIncludeGatesOf(field);
      if (fieldAvailableOnSubschema(subschema, typeName, fieldName)) {
        continue;
      }
      for (const fullDep of depsByType[typeName]?.[fieldName] ?? []) {
        // Another subgraph can own part of a composite dependency.
        const dep = fullDep.selectionSet
          ? filterSelectionTreeForSubschema(
              subschema,
              typeName,
              fullDep,
              planCtx.stitchingInfo,
              schema,
            )
          : fullDep;
        if (dep?.kind !== Kind.FIELD) {
          continue;
        }
        const depName = dep.name.value;
        const plainKey = fieldNodeKey(dep);
        const depKey = [plainKey, ...new Set(gates.map(skipIncludeGateKey))].sort().join(' ');
        const unconditional = missing.get(plainKey);
        if (
          depName === '__typename' ||
          (unconditional && dependencyCovers(unconditional, dep, planCtx)) ||
          !fieldAvailableOnSubschema(subschema, typeName, depName) ||
          (!dep.selectionSet &&
            !dep.alias &&
            !dep.arguments?.length &&
            selectionSetHasUnaliasedField(present, depName, typeName, schema, fragments))
        ) {
          continue;
        }
        const variantKey = compatibleKey(missing, depKey, dep, schema, fragments);
        const added = missing.get(variantKey);
        if (added) {
          // `maker { name }` for one field and `maker { code }` for another.
          if (dep.selectionSet) {
            missing.set(variantKey, mergeFieldNodes(added, dep));
          }
          continue;
        }
        missing.set(variantKey, gates.length ? withGates(dep, gates) : dep);
        typesPerDep.set(variantKey, (typesPerDep.get(variantKey) ?? 0) + 1);
      }
    }
    if (missing.size) {
      missingByType.set(typeName, missing);
    }
  }
  if (!missingByType.size) {
    return [];
  }

  const subInterface = subschema.transformedSchema.getType(interfaceName);
  const interfaceFields = isInterfaceType(subInterface) ? subInterface.getFields() : undefined;
  const isSharedKey = (depKey: string, dep: FieldNode) =>
    !dep.selectionSet &&
    !dep.alias &&
    !dep.arguments?.length &&
    interfaceFields?.[dep.name.value] != null &&
    typesPerDep.get(depKey) === implementingTypes.length;

  const fieldsByType = new Map<string, Map<string, FieldNode[]>>();
  const fieldsOf = (typeName: string) => {
    let fields = fieldsByType.get(typeName);
    if (!fields) {
      fields = fieldsOnType(occupied.selections, typeName, schema, fragments);
      fieldsByType.set(typeName, fields);
    }
    return fields;
  };
  const conflictsOn = (typeName: string, dep: FieldNode) =>
    fieldsOf(typeName)
      .get(responseNameOf(dep))
      ?.some(other => fieldsConflict(other, dep, schema, fragments)) ?? false;
  const typeNames = [...missingByType.keys()];
  const onInterface = new Map<string, FieldNode>();
  for (const [depKey, dep] of missingByType.get(typeNames[0]!)!) {
    if (!isSharedKey(depKey, dep)) {
      continue;
    }
    const shared = mergeKeyFieldForInjection(dep, occupied, fragments);
    if (shared === dep && typeNames.some(typeName => conflictsOn(typeName, dep))) {
      continue;
    }
    onInterface.set(depKey, shared);
    const name = responseNameOf(shared);
    for (const typeName of typeNames) {
      const fields = fieldsOf(typeName);
      fields.set(name, [...(fields.get(name) ?? []), shared]);
    }
  }

  const perType: SelectionNode[] = [];
  for (const [typeName, missing] of missingByType) {
    const selections: SelectionNode[] = [];
    let takenNames: Set<string> | undefined;
    const isolatedByDep = new Map<string, FieldNode>();
    for (const [depKey, dep] of missing) {
      if (onInterface.has(depKey)) {
        continue;
      }
      const byName = fieldsOf(typeName);
      const conflict = conflictsOn(typeName, dep);
      let injected = dep;
      if (conflict && !dep.alias && !hasArgumentsDeep(dep)) {
        injected = mergeKeyFieldForInjection(dep, occupied, fragments);
      }
      if (conflict && injected === dep) {
        const gates = (dep.directives ?? []).filter(isSkipOrIncludeDirective);
        const isolatedKey = compatibleKey(isolatedByDep, fieldNodeKey(dep), dep, schema, fragments);
        let isolated = isolatedByDep.get(isolatedKey);
        if (!isolated) {
          takenNames ??= new Set([
            ...collectObjectResponseKeys(occupied, fragments),
            ...byName.keys(),
            ...[...missing.values()].map(responseNameOf),
          ]);
          // `price(currency: 1)` and `price(currency: 2)` cannot share a response name,
          // even under different conditions.
          isolated = isolateResolveToDepAgainstSelection(
            planCtx,
            typeName,
            gates.length ? withoutGates(dep) : dep,
            takenNames,
            merged => {
              const kept = merged.selectionSet
                ? filterSelectionTreeForSubschema(
                    subschema,
                    typeName,
                    merged,
                    planCtx.stitchingInfo,
                    schema,
                  )
                : merged;
              return kept?.kind === Kind.FIELD ? kept : merged;
            },
          );
          isolatedByDep.set(isolatedKey, isolated);
        }
        injected = gates.length ? withGates(isolated, gates) : isolated;
      }
      const name = responseNameOf(injected);
      takenNames?.add(name);
      const fields = byName.get(name);
      if (fields) {
        fields.push(injected);
      } else {
        byName.set(name, [injected]);
      }
      selections.push(wrapFieldWithSkipIncludeGates(injected, typeName));
    }
    if (selections.length) {
      perType.push({
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: { kind: Kind.NAMED_TYPE, name: { kind: Kind.NAME, value: typeName } },
        selectionSet: selectionSetOf(selections),
      });
    }
  }
  return [
    ...[...onInterface.values()].map(key => wrapFieldWithSkipIncludeGates(key, interfaceName)),
    ...perType,
  ];
}
