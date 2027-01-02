import {
  Kind,
  type DirectiveNode,
  type FieldNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { stripOwnSkipIncludeDirectives } from '../../complete/runIfRoot.js';
import { fieldResponseKey } from '../../optimize/fetchKeys.js';
import { mergeFieldNodesByResponseKey } from '../mergeFieldNodes.js';
import { isSkipOrIncludeDirective } from '../mergeFieldsOccupancy.js';
import { wrapFieldWithSkipIncludeGates } from '../mergeKeyInject.js';
import { skipIncludeGateKey, stampSkipIncludeOntoFields } from '../skipIncludeStamp.js';
import { gateOf, inputNeedOf, widenedGates, type InputNeeds, type InputReader } from './inputs.js';

export function gatesOf(directives: readonly DirectiveNode[] | undefined): DirectiveNode[] {
  return directives?.filter(isSkipOrIncludeDirective) ?? [];
}

export function gateKey(gates: readonly DirectiveNode[]): string {
  return gates.map(skipIncludeGateKey).sort().join('&');
}

/**
 * Keep each condition of a field that the client selects under several
 * conditions. `restampSkipIncludeFromOriginals` leaves such a field without one.
 */
export function restampAlternativeSkipInclude(
  selectionSet: SelectionSetNode,
  originals: readonly FieldNode[],
  applies: (field: FieldNode) => boolean,
): SelectionSetNode {
  if (!originals.some(original => original.directives?.length)) {
    return selectionSet;
  }
  let changed = false;
  const wrapped = new Set<string>();
  const selections = selectionSet.selections.flatMap((selection): SelectionNode[] => {
    if (selection.kind !== Kind.FIELD || gatesOf(selection.directives).length) {
      return [selection];
    }
    const key = fieldResponseKey(selection);
    if (wrapped.has(key)) {
      return [];
    }
    const alternatives = new Map<string, DirectiveNode[]>();
    for (const original of originals) {
      if (fieldResponseKey(original) === key) {
        const gates = gatesOf(original.directives);
        alternatives.set(gateKey(gates), gates);
      }
    }
    if (alternatives.size < 2 || alternatives.has('') || !applies(selection)) {
      return [selection];
    }
    changed = true;
    wrapped.add(key);
    const twins = selectionSet.selections.filter(
      (other): other is FieldNode =>
        other.kind === Kind.FIELD &&
        fieldResponseKey(other) === key &&
        !gatesOf(other.directives).length,
    );
    const field = twins.length > 1 ? mergeFieldNodesByResponseKey(twins)[0]! : selection;
    return [...alternatives.values()].map(gates =>
      wrapFieldWithSkipIncludeGates(stampSkipIncludeOntoFields([field], gates)[0]!),
    );
  });
  return changed ? { ...selectionSet, selections } : selectionSet;
}

/**
 * Give the selections below a field that the client selects under several conditions the
 * conditions of their own occurrence. `p @include(if: $a) { c } p @include(if: $b) { c d }`
 * fetches `d` only when `$b` holds.
 */
export function withParentSkipInclude(
  fields: FieldNode[],
  reader: InputReader,
  typeName: string,
  isLocal: (fieldName: string) => boolean,
): FieldNode[] {
  if (!fields.some(field => field.selectionSet && field.directives?.length)) {
    return fields;
  }
  const groups = new Map<string, FieldNode[]>();
  for (const field of fields) {
    if (field.selectionSet) {
      const key = fieldResponseKey(field);
      groups.set(key, [...(groups.get(key) ?? []), field]);
    }
  }
  let needs: InputNeeds | undefined;
  return fields.flatMap(field => {
    const group = groups.get(fieldResponseKey(field));
    if (
      !field.selectionSet ||
      group == null ||
      group.length < 2 ||
      isLocal(field.name.value) ||
      new Set(group.map(o => gateKey(gatesOf(o.directives)))).size < 2
    ) {
      return [field];
    }
    if (field !== group[0]) {
      return [];
    }
    needs ??= reader.needsOf(
      typeName,
      fields.map(o => ({ field: o, gate: gateOf(o.directives) })),
    );
    const need = inputNeedOf(needs, field);
    const selections = group.flatMap(o => {
      const gates = gatesOf(o.directives);
      return o.selectionSet!.selections.map((selection): SelectionNode =>
        gates.length
          ? { ...selection, directives: [...(selection.directives ?? []), ...gates] }
          : selection,
      );
    });
    // Fields above read the inputs below this field under their own conditions.
    for (const input of need?.inputs ?? []) {
      const alternatives = widenedGates(need!, need!.gate);
      for (const child of input.selectionSet?.selections ?? []) {
        if (!alternatives.length) {
          selections.push(child);
        }
        for (const gates of alternatives) {
          selections.push({ ...child, directives: [...(child.directives ?? []), ...gates] });
        }
      }
    }
    return [
      {
        ...stripOwnSkipIncludeDirectives(field),
        selectionSet: { kind: Kind.SELECTION_SET, selections },
      },
    ];
  });
}
