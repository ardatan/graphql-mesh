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
import {
  fieldNodeKeyIgnoringAlias,
  isolateResolveToDepAgainstSelection,
  planFieldNodesByField,
} from '../resolveTo/deps.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { fieldNodeKey } from '../selection/fieldNodeKey.js';
import { mergeFieldNodes } from '../selection/mergeFieldNodes.js';
import { isSkipOrIncludeDirective } from '../selection/mergeFieldsOccupancy.js';
import {
  mergeKeyFieldForInjection,
  wrapFieldWithSkipIncludeGates,
} from '../selection/mergeKeyInject.js';
import {
  collectObjectResponseKeys,
  fragmentConditionCoversType,
} from '../selection/responseKeys.js';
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

function responseNameOf(field: FieldNode): string {
  return field.alias?.value ?? field.name.value;
}

/** Fields that can land on one object of `typeName`, by response name. */
function fieldsOnType(
  selections: readonly SelectionNode[],
  typeName: string,
  { schema, fragments }: PlanCtx,
): Map<string, FieldNode[]> {
  const byName = new Map<string, FieldNode[]>();
  const seenSpreads = new Set<string>();
  const visit = (list: readonly SelectionNode[]) => {
    for (const sel of list) {
      if (sel.kind === Kind.FIELD) {
        const name = responseNameOf(sel);
        const fields = byName.get(name);
        if (fields) {
          fields.push(sel);
        } else {
          byName.set(name, [sel]);
        }
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        if (seenSpreads.has(sel.name.value)) {
          continue;
        }
        seenSpreads.add(sel.name.value);
      }
      const fragment = sel.kind === Kind.FRAGMENT_SPREAD ? fragments[sel.name.value] : sel;
      const condition = fragment?.typeCondition?.name.value;
      if (
        fragment &&
        (condition == null || fragmentConditionCoversType(condition, typeName, schema))
      ) {
        visit(fragment.selectionSet.selections);
      }
    }
  };
  visit(selections);
  return byName;
}

function dependencyCovers(have: FieldNode, needed: FieldNode): boolean {
  return (
    !needed.selectionSet ||
    (!!have.selectionSet && selectionCovers(have.selectionSet, needed.selectionSet))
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
          (unconditional && dependencyCovers(unconditional, dep)) ||
          !fieldAvailableOnSubschema(subschema, typeName, depName) ||
          (!dep.selectionSet &&
            !dep.arguments?.length &&
            selectionSetHasUnaliasedField(present, depName, typeName, schema, fragments))
        ) {
          continue;
        }
        const added = missing.get(depKey);
        if (added) {
          // `maker { name }` for one field and `maker { code }` for another.
          missing.set(depKey, mergeFieldNodes(added, dep));
          continue;
        }
        missing.set(depKey, gates.length ? withGates(dep, gates) : dep);
        typesPerDep.set(depKey, (typesPerDep.get(depKey) ?? 0) + 1);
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
    !dep.arguments?.length &&
    interfaceFields?.[dep.name.value] != null &&
    typesPerDep.get(depKey) === implementingTypes.length;

  const onInterface = new Map<string, FieldNode>();
  for (const missing of missingByType.values()) {
    for (const [depKey, dep] of missing) {
      if (isSharedKey(depKey, dep) && !onInterface.has(depKey)) {
        onInterface.set(depKey, mergeKeyFieldForInjection(dep, occupied, fragments));
      }
    }
  }

  const perType: SelectionNode[] = [];
  for (const [typeName, missing] of missingByType) {
    const selections: SelectionNode[] = [];
    let byName: Map<string, FieldNode[]> | undefined;
    let takenNames: Set<string> | undefined;
    const isolatedByDep = new Map<string, FieldNode>();
    for (const [depKey, dep] of missing) {
      if (onInterface.has(depKey)) {
        continue;
      }
      byName ??= fieldsOnType([...occupied.selections, ...onInterface.values()], typeName, planCtx);
      const key = fieldNodeKey(dep);
      const identity = fieldNodeKeyIgnoringAlias(dep);
      const conflict = byName
        .get(responseNameOf(dep))
        ?.some(other => fieldNodeKeyIgnoringAlias(other) !== identity);
      let injected = dep;
      if (conflict && !dep.alias && !dep.arguments?.length) {
        injected = mergeKeyFieldForInjection(dep, occupied, fragments);
      }
      if (conflict && injected === dep) {
        const gates = (dep.directives ?? []).filter(isSkipOrIncludeDirective);
        let isolated = isolatedByDep.get(key);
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
          isolatedByDep.set(key, isolated);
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
