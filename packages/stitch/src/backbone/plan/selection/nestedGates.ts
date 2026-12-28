import {
  Kind,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { fieldResponseKey } from '../optimize/fetchKeys.js';
import { isSkipOrIncludeDirective } from './mergeFieldsOccupancy.js';
import { wrapFieldWithSkipIncludeGates } from './mergeKeyInject.js';
import { skipIncludeGateKey, stampSkipIncludeOntoFields } from './skipIncludeStamp.js';

type Fragments = Record<string, FragmentDefinitionNode>;

type Occurrence = { field: FieldNode; gates: DirectiveNode[]; typeCondition?: string };

function gatesOf(directives: readonly DirectiveNode[] | undefined): DirectiveNode[] {
  return directives?.filter(isSkipOrIncludeDirective) ?? [];
}

function gateKey(gates: readonly DirectiveNode[]): string {
  return gates.map(skipIncludeGateKey).sort().join('&');
}

function hasGates(selections: readonly SelectionNode[], fragments: Fragments): boolean {
  for (const selection of selections) {
    if (selection.directives?.some(isSkipOrIncludeDirective)) {
      return true;
    }
    const target =
      selection.kind === Kind.FRAGMENT_SPREAD ? fragments[selection.name.value] : selection;
    if (target?.selectionSet && hasGates(target.selectionSet.selections, fragments)) {
      return true;
    }
  }
  return false;
}

function collectOccurrences(
  selections: readonly SelectionNode[],
  fragments: Fragments,
  occurrences: Map<string, Occurrence[]>,
  parentGates: readonly DirectiveNode[] = [],
  typeCondition?: string,
) {
  for (const selection of selections) {
    const gates = [...parentGates, ...gatesOf(selection.directives)];
    if (selection.kind === Kind.FIELD) {
      const key = fieldResponseKey(selection);
      const list = occurrences.get(key) ?? [];
      list.push({ field: selection, gates, typeCondition });
      occurrences.set(key, list);
      continue;
    }
    const target =
      selection.kind === Kind.FRAGMENT_SPREAD ? fragments[selection.name.value] : selection;
    if (target != null) {
      collectOccurrences(
        target.selectionSet.selections,
        fragments,
        occurrences,
        gates,
        target.typeCondition?.name.value ?? typeCondition,
      );
    }
  }
}

function restoreSelectionSet(
  selectionSet: SelectionSetNode,
  originals: readonly SelectionNode[],
  fragments: Fragments,
): SelectionSetNode {
  if (!hasGates(originals, fragments)) {
    return selectionSet;
  }
  const occurrences = new Map<string, Occurrence[]>();
  collectOccurrences(originals, fragments, occurrences);
  const restore = (set: SelectionSetNode, typeCondition?: string): SelectionSetNode => {
    const selections: SelectionNode[] = [];
    for (const selection of set.selections) {
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        selections.push({
          ...selection,
          selectionSet: restore(
            selection.selectionSet,
            selection.typeCondition?.name.value ?? typeCondition,
          ),
        });
        continue;
      }
      const found =
        selection.kind === Kind.FIELD
          ? occurrences
              .get(fieldResponseKey(selection))
              ?.filter(o => o.field.name.value === selection.name.value)
          : undefined;
      if (selection.kind !== Kind.FIELD || !found?.length) {
        selections.push(selection);
        continue;
      }
      const sameType = typeCondition ? found.filter(o => o.typeCondition === typeCondition) : [];
      const matching = sameType.length ? sameType : found;
      const field: FieldNode = selection.selectionSet
        ? {
            ...selection,
            selectionSet: restoreSelectionSet(
              selection.selectionSet,
              matching.flatMap(o => o.field.selectionSet?.selections ?? []),
              fragments,
            ),
          }
        : selection;
      const distinct = new Map(matching.map(o => [gateKey(o.gates), o.gates]));
      if (distinct.has('')) {
        selections.push(field);
      } else if (distinct.size === 1) {
        selections.push(stampSkipIncludeOntoFields([field], matching[0]!.gates)[0]!);
      } else {
        for (const gates of distinct.values()) {
          selections.push(
            wrapFieldWithSkipIncludeGates(stampSkipIncludeOntoFields([field], gates)[0]!),
          );
        }
      }
    }
    return { ...set, selections };
  };
  return restore(selectionSet);
}

/**
 * Put back the `@skip` and `@include` conditions of the client selection below
 * fields that were planned without them.
 */
export function restoreNestedSkipInclude(
  fields: FieldNode[],
  originals: readonly FieldNode[],
  fragments: Fragments,
  inputsOf?: (fieldName: string) => readonly FieldNode[] | undefined,
): FieldNode[] {
  let restored: FieldNode[] | undefined;
  let inputs: Set<string> | undefined;
  fields.forEach((field, i) => {
    if (!field.selectionSet) {
      return;
    }
    const key = fieldResponseKey(field);
    const nested = originals
      .filter(o => fieldResponseKey(o) === key && o.name.value === field.name.value)
      .flatMap(o => o.selectionSet?.selections ?? []);
    const selectionSet = restoreSelectionSet(field.selectionSet, nested, fragments);
    if (selectionSet !== field.selectionSet) {
      inputs ??= new Set(
        originals.flatMap(o => inputsOf?.(o.name.value)?.map(input => input.name.value) ?? []),
      );
      // Another field reads this one as its `@requires` input.
      if (inputs.has(field.name.value)) {
        return;
      }
      restored ??= [...fields];
      restored[i] = { ...field, selectionSet };
    }
  });
  return restored ?? fields;
}

/**
 * Keep each condition of a field that the client selects under several
 * conditions. `restampSkipIncludeFromOriginals` leaves such a field without one.
 */
export function restampAlternativeSkipInclude(
  selectionSet: SelectionSetNode,
  originals: readonly FieldNode[],
  applies: (fieldName: string) => boolean,
): SelectionSetNode {
  if (!originals.some(original => original.directives?.length)) {
    return selectionSet;
  }
  let changed = false;
  const selections = selectionSet.selections.flatMap((selection): SelectionNode[] => {
    if (selection.kind !== Kind.FIELD || gatesOf(selection.directives).length) {
      return [selection];
    }
    const key = fieldResponseKey(selection);
    const alternatives = new Map<string, DirectiveNode[]>();
    for (const original of originals) {
      if (fieldResponseKey(original) === key) {
        const gates = gatesOf(original.directives);
        alternatives.set(gateKey(gates), gates);
      }
    }
    if (alternatives.size < 2 || alternatives.has('') || !applies(selection.name.value)) {
      return [selection];
    }
    changed = true;
    return [...alternatives.values()].map(gates =>
      wrapFieldWithSkipIncludeGates(stampSkipIncludeOntoFields([selection], gates)[0]!),
    );
  });
  return changed ? { ...selectionSet, selections } : selectionSet;
}
