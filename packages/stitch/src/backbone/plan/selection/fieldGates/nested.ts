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
import { mergeFieldNodesByResponseKey } from '../mergeFieldNodes.js';
import { isSkipOrIncludeDirective } from '../mergeFieldsOccupancy.js';
import { wrapFieldWithSkipIncludeGates } from '../mergeKeyInject.js';
import { skipIncludeGateKey, stampSkipIncludeOntoFields } from '../skipIncludeStamp.js';
import {
  childInputNeeds,
  gateOf,
  inputNeedOf,
  leavesOutInput,
  widenedGates,
  type InputNeeds,
  type InputReader,
} from './inputs.js';
import { gateKey, gatesOf } from './occurrences.js';

type Fragments = Record<string, FragmentDefinitionNode>;

type Occurrence = { field: FieldNode; gates: DirectiveNode[]; typeCondition?: string };
/** Selections of one object and the conditions of the field occurrence that holds them. */
type Originals = { selections: readonly SelectionNode[]; gates?: readonly DirectiveNode[] };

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

function hasAnyGates(originals: readonly Originals[], fragments: Fragments): boolean {
  const [first] = originals;
  return originals.some(
    ({ selections, gates = [] }) =>
      hasGates(selections, fragments) || gateKey(gates) !== gateKey(first?.gates ?? []),
  );
}

/** The selections below each occurrence of a field, with the conditions of that occurrence. */
function childrenOf(occurrences: readonly Occurrence[]): Originals[] {
  const distinct = new Set(occurrences.map(o => gateKey(o.gates))).size > 1;
  return occurrences.map(o => ({
    selections: o.field.selectionSet?.selections ?? [],
    gates: distinct ? o.gates : undefined,
  }));
}

function restoreSelectionSet(
  selectionSet: SelectionSetNode,
  originals: readonly Originals[],
  fragments: Fragments,
  reader: InputReader,
  typeName: string | undefined,
  inherited?: InputNeeds,
): SelectionSetNode {
  if (!hasAnyGates(originals, fragments)) {
    return selectionSet;
  }
  const occurrences = new Map<string, Occurrence[]>();
  for (const { selections, gates } of originals) {
    collectOccurrences(selections, fragments, occurrences, gates);
  }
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
              childrenOf(matching),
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
      let distinct = new Map(matching.map(o => [gateKey(o.gates), o.gates]));
      if (need != null && !distinct.has('')) {
        const gate = anyGate([...distinct.values()].map(gates => gateOf(gates)));
        if (leavesOutInput(need, gate)) {
          const alternatives = widenedGates(need, gate);
          distinct = alternatives.length
            ? new Map(alternatives.map(gates => [gateKey(gates), gates]))
            : new Map([['', []]]);
        }
      }
      if (distinct.has('')) {
        selections.push(field);
      } else if (distinct.size === 1) {
        selections.push(stampSkipIncludeOntoFields([field], [...distinct.values()][0]!)[0]!);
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
 * `@requires` input under other conditions is fetched under either of them.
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
  const merged = new Set<string>();
  fields.forEach((field, i) => {
    if (!field.selectionSet) {
      return;
    }
    const key = fieldResponseKey(field);
    if (merged.has(key)) {
      return;
    }
    const nested = childrenOf(
      originals
        .filter(o => fieldResponseKey(o) === key && o.name.value === field.name.value)
        .map(o => ({ field: o, gates: gatesOf(o.directives) })),
    );
    if (!hasAnyGates(nested, fragments)) {
      return;
    }
    // Plan every occurrence of the field together, so that no alias is left out.
    const twins = fields.filter(
      other =>
        other.selectionSet &&
        fieldResponseKey(other) === key &&
        other.name.value === field.name.value,
    );
    const whole = twins.length > 1 ? mergeFieldNodesByResponseKey(twins)[0]! : field;
    needs ??= reader.needsOf(
      typeName,
      originals.map(o => ({ field: o, gate: gateOf(o.directives) })),
    );
    const selectionSet = restoreSelectionSet(
      whole.selectionSet!,
      nested,
      fragments,
      reader,
      reader.childTypeOf(typeName, field.name.value),
      childInputNeeds(inputNeedOf(needs, field)),
    );
    if (twins.length > 1) {
      merged.add(key);
    }
    if (selectionSet !== field.selectionSet) {
      restored ??= [...fields];
      restored[i] = { ...whole, selectionSet };
    }
  });
  if (restored == null || !merged.size) {
    return restored ?? fields;
  }
  const seen = new Set<string>();
  return restored.filter(field => {
    const key = fieldResponseKey(field);
    if (!field.selectionSet || !merged.has(key)) {
      return true;
    }
    if (seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}
