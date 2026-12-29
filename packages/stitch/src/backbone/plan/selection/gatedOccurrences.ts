import {
  Kind,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type SelectionNode,
} from 'graphql';
import { fieldNodeKey } from './fieldNodeKey.js';
import { mergeFieldNodes } from './mergeFieldNodes.js';
import { isSkipOrIncludeDirective } from './mergeFieldsOccupancy.js';
import { directivesGateKey, selectionSetOf } from './setBasics.js';
import { skipIncludeGateKey } from './skipIncludeStamp.js';

export type Fragments = Record<string, FragmentDefinitionNode>;
export type Gates = ReadonlySet<string>;

interface Selected {
  field: FieldNode;
  gates: Gates;
  /** Type conditions and `@defer` around the field, outermost first. */
  scope: string;
}

/** Conditions that decide whether the selection applies, or null when it never does. */
export function gatesOf(
  directives: readonly DirectiveNode[] | undefined,
  outer?: Gates,
): Gates | null {
  const gates = new Set(outer);
  for (const directive of directives ?? []) {
    if (!isSkipOrIncludeDirective(directive)) {
      continue;
    }
    const key = skipIncludeGateKey(directive);
    if (key === 'include:false' || key === 'skip:true') {
      return null;
    }
    if (key !== 'include:true' && key !== 'skip:false') {
      gates.add(key);
    }
  }
  for (const key of gates) {
    if (key.startsWith('include:') && gates.has(`skip:${key.slice('include:'.length)}`)) {
      return null;
    }
  }
  return gates;
}

export function isSubset(gates: Gates, of: Gates): boolean {
  for (const key of gates) {
    if (!of.has(key)) {
      return false;
    }
  }
  return true;
}

export function collectSelected(
  selections: readonly SelectionNode[],
  fragments: Fragments,
  gates: Gates,
  scope = '',
  out: Selected[] = [],
): Selected[] {
  for (const sel of selections) {
    const definition = sel.kind === Kind.FRAGMENT_SPREAD ? fragments[sel.name.value] : undefined;
    const own = gatesOf([...(definition?.directives ?? []), ...(sel.directives ?? [])], gates);
    if (own == null) {
      continue;
    }
    if (sel.kind === Kind.FIELD) {
      out.push({ field: sel, gates: own, scope });
      continue;
    }
    const fragment = sel.kind === Kind.INLINE_FRAGMENT ? sel : definition;
    if (fragment) {
      const condition = fragment.typeCondition?.name.value;
      const others = sel.directives?.filter(d => !isSkipOrIncludeDirective(d));
      collectSelected(
        fragment.selectionSet.selections,
        fragments,
        own,
        scope +
          (condition ? `${condition}\0` : '') +
          (others?.length ? `${directivesGateKey(others)}\0` : ''),
        out,
      );
    }
  }
  return out;
}

/** True when `others` select the same data whenever `selected` applies. */
function isCovered(selected: Selected, others: readonly Selected[], fragments: Fragments): boolean {
  const key = fieldNodeKey(selected.field);
  const matches = others.filter(
    other =>
      selected.scope.startsWith(other.scope) &&
      isSubset(other.gates, selected.gates) &&
      fieldNodeKey(other.field) === key,
  );
  if (!matches.length || !selected.field.selectionSet) {
    return matches.length > 0;
  }
  const nested = matches.flatMap(({ field, gates }) =>
    collectSelected(field.selectionSet?.selections ?? [], fragments, gates),
  );
  return collectSelected(selected.field.selectionSet.selections, fragments, selected.gates).every(
    child => isCovered(child, nested, fragments),
  );
}

function hasSameConditions(occurrences: readonly FieldNode[]): boolean {
  const ids = occurrences.map(({ directives }) => {
    const gates = gatesOf(directives);
    return gates && [...gates].sort().join();
  });
  return ids.every(id => id === ids[0]);
}

/**
 * Occurrences of one field, one per distinct set of `@skip`/`@include`
 * conditions. Merging `depot { city }` with `depot @include(if: $a) { code }`
 * would put `$a` on `city` too.
 *
 * What an occurrence with fewer conditions already selects is left out of the
 * others, so that it is not fetched twice.
 */
function separate(occurrences: readonly FieldNode[], fragments: Fragments): FieldNode[] {
  const byGates = new Map<string, { field: FieldNode; gates: Gates }>();
  for (const field of occurrences) {
    const gates = gatesOf(field.directives);
    if (gates) {
      const id = [...gates].sort().join();
      const same = byGates.get(id);
      byGates.set(id, { field: same ? mergeFieldNodes(same.field, field) : field, gates });
    }
  }
  const kept: FieldNode[] = [];
  const selectedSoFar: Selected[] = [];
  for (const { field, gates } of [...byGates.values()].sort(
    (a, b) => a.gates.size - b.gates.size,
  )) {
    const own = collectSelected([field], fragments, new Set());
    if (isCovered(own[0]!, selectedSoFar, fragments)) {
      continue;
    }
    const nested = selectedSoFar
      .filter(other => isSubset(other.gates, gates))
      .flatMap(other =>
        collectSelected(other.field.selectionSet?.selections ?? [], fragments, other.gates),
      );
    // Without another occurrence that is always there too, this one decides
    // whether the object itself is in the response.
    const rest = nested.length
      ? field.selectionSet?.selections.filter(
          sel =>
            !collectSelected([sel], fragments, gates).every(s => isCovered(s, nested, fragments)),
        )
      : undefined;
    kept.push(rest ? { ...field, selectionSet: selectionSetOf(rest) } : field);
    selectedSoFar.push(...own);
  }
  return kept.length ? kept : [occurrences[0]!];
}

/**
 * Fields selected more than once with different `@skip`/`@include`
 * conditions, by response name, with the occurrences to plan for each.
 */
export function separateGatedOccurrences(
  fields: readonly FieldNode[],
  fragments: Fragments,
): Map<string, FieldNode[]> {
  const result = new Map<string, FieldNode[]>();
  if (!fields.some(field => field.directives?.some(isSkipOrIncludeDirective))) {
    return result;
  }
  const byKey = new Map<string, FieldNode[]>();
  for (const field of fields) {
    const key = field.alias?.value ?? field.name.value;
    const list = byKey.get(key);
    if (!list) {
      byKey.set(key, [field]);
    } else if (fieldNodeKey(list[0]!) === fieldNodeKey(field)) {
      list.push(field);
    }
  }
  for (const [key, occurrences] of byKey) {
    if (!hasSameConditions(occurrences)) {
      result.set(key, separate(occurrences, fragments));
    }
  }
  return result;
}
