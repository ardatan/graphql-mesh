import {
  Kind,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { fieldResponseKey } from '../../optimize/fetchKeys.js';
import { anyGate } from '../dependencyRemaps/gates.js';
import { isSkipOrIncludeDirective } from '../mergeFieldsOccupancy.js';
import { wrapFieldWithSkipIncludeGates } from '../mergeKeyInject.js';
import { skipIncludeGateKey, stampSkipIncludeOntoFields } from '../skipIncludeStamp.js';
import {
  childInputNeeds,
  gateOf,
  inputNeedOf,
  leavesOutInput,
  type InputNeeds,
  type InputReader,
} from './inputs.js';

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
    const gates = gatesOf([...parentGates, ...(selection.directives ?? [])]).filter(
      (gate, i, all) =>
        all.findIndex(other => skipIncludeGateKey(other) === skipIncludeGateKey(gate)) === i,
    );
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
  reader: InputReader,
  typeName: string | undefined,
  inherited?: InputNeeds,
): SelectionSetNode {
  if (!hasGates(originals, fragments)) {
    return selectionSet;
  }
  const occurrences = new Map<string, Occurrence[]>();
  collectOccurrences(originals, fragments, occurrences);
  let needs: InputNeeds | undefined;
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
      const applicable = typeCondition
        ? found.filter(
            o => o.typeCondition == null || reader.overlaps(o.typeCondition, typeCondition),
          )
        : [];
      const matching = applicable.length ? applicable : found;
      needs ??= reader.needsOf(
        typeName,
        [...occurrences.values()].flat().map(o => ({
          field: o.field,
          gate: gateOf(o.gates),
          typeCondition: o.typeCondition,
        })),
        inherited,
      );
      const need = inputNeedOf(needs, selection);
      const field: FieldNode = selection.selectionSet
        ? {
            ...selection,
            selectionSet: restoreSelectionSet(
              selection.selectionSet,
              matching.flatMap(o => o.field.selectionSet?.selections ?? []),
              fragments,
              reader,
              reader.childTypeOf(
                typeCondition ?? matching[0]!.typeCondition ?? typeName,
                selection.name.value,
              ),
              childInputNeeds(need),
            ),
          }
        : selection;
      const distinct = new Map(matching.map(o => [gateKey(o.gates), o.gates]));
      if (
        distinct.has('') ||
        (need != null &&
          leavesOutInput(need, anyGate([...distinct.values()].map(gates => gateOf(gates)))))
      ) {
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
 * fields that were planned without them. A field that another field reads as its
 * `@requires` input under other conditions stays without one.
 */
export function restoreNestedSkipInclude(
  fields: FieldNode[],
  originals: readonly FieldNode[],
  fragments: Fragments,
  reader: InputReader,
  typeName: string,
): FieldNode[] {
  let restored: FieldNode[] | undefined;
  let needs: InputNeeds | undefined;
  fields.forEach((field, i) => {
    if (!field.selectionSet) {
      return;
    }
    const key = fieldResponseKey(field);
    const nested = originals
      .filter(o => fieldResponseKey(o) === key && o.name.value === field.name.value)
      .flatMap(o => o.selectionSet?.selections ?? []);
    if (!hasGates(nested, fragments)) {
      return;
    }
    needs ??= reader.needsOf(
      typeName,
      originals.map(o => ({ field: o, gate: gateOf(o.directives) })),
    );
    const selectionSet = restoreSelectionSet(
      field.selectionSet,
      nested,
      fragments,
      reader,
      reader.childTypeOf(typeName, field.name.value),
      childInputNeeds(inputNeedOf(needs, field)),
    );
    if (selectionSet !== field.selectionSet) {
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
