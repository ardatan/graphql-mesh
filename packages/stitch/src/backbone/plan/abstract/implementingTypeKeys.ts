import {
  isInterfaceType,
  Kind,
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
import { fieldNodeKey } from '../selection/fieldNodeKey.js';
import { mergeFieldNodes } from '../selection/mergeFieldNodes.js';
import {
  collectOccupiedResponseKeys,
  findFieldOccupyingResponseKey,
  isSkipOrIncludeDirective,
} from '../selection/mergeFieldsOccupancy.js';
import {
  mergeKeyFieldForInjection,
  wrapFieldWithSkipIncludeGates,
} from '../selection/mergeKeyInject.js';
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
    const rawType = subschema.schema.getType(typeName);
    const rawFields = rawType && 'getFields' in rawType ? rawType.getFields() : undefined;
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
          rawFields?.[depName] == null ||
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
        missing.set(
          depKey,
          gates.length ? { ...dep, directives: [...(dep.directives ?? []), ...gates] } : dep,
        );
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

  const inject = (dep: FieldNode, typeName: string): SelectionNode => {
    const occupying = findFieldOccupyingResponseKey(occupied.selections, dep.name.value);
    if (dep.arguments?.length && occupying && fieldNodeKey(occupying) !== fieldNodeKey(dep)) {
      return wrapFieldWithSkipIncludeGates(
        isolateResolveToDepAgainstSelection(
          planCtx,
          typeName,
          dep,
          collectOccupiedResponseKeys(occupied.selections, new Map()),
        ),
        typeName,
      );
    }
    return wrapFieldWithSkipIncludeGates(
      mergeKeyFieldForInjection(dep, occupied, fragments),
      typeName,
    );
  };

  const rawInterface = subschema.schema.getType(interfaceName);
  const interfaceFields = isInterfaceType(rawInterface) ? rawInterface.getFields() : undefined;
  const onInterface = new Map<string, SelectionNode>();
  const perType: SelectionNode[] = [];
  for (const [typeName, missing] of missingByType) {
    const selections: SelectionNode[] = [];
    for (const [depKey, dep] of missing) {
      if (
        !dep.selectionSet &&
        !dep.arguments?.length &&
        interfaceFields?.[dep.name.value] != null &&
        typesPerDep.get(depKey) === implementingTypes.length
      ) {
        if (!onInterface.has(depKey)) {
          onInterface.set(depKey, inject(dep, interfaceName));
        }
      } else {
        selections.push(inject(dep, typeName));
      }
    }
    if (selections.length) {
      perType.push({
        kind: Kind.INLINE_FRAGMENT,
        typeCondition: { kind: Kind.NAMED_TYPE, name: { kind: Kind.NAME, value: typeName } },
        selectionSet: selectionSetOf(selections),
      });
    }
  }
  return [...onInterface.values(), ...perType];
}
