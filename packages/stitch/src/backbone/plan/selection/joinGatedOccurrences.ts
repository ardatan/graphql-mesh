import {
  getNamedType,
  isInterfaceType,
  isObjectType,
  Kind,
  type DirectiveNode,
  type FieldNode,
  type GraphQLSchema,
  type SelectionNode,
} from 'graphql';
import { fieldNodeKey } from './fieldNodeKey.js';
import { collectSelected, gatesOf, isSubset, type Fragments } from './gatedOccurrences.js';
import { mergeFieldNodes } from './mergeFieldNodes.js';
import { isSkipOrIncludeDirective } from './mergeFieldsOccupancy.js';
import { wrapSelectionsWithGateDirectives } from './mergeKeyInject.js';
import { flattenToFieldNodes } from './runIfGates.js';
import { selectionSetOf } from './setBasics.js';
import { skipIncludeGateKey, stampSkipIncludeOntoFields } from './skipIncludeStamp.js';

export interface JoinContext {
  schema: GraphQLSchema;
  fragments: Fragments;
  /** Type that has the separated fields. */
  typeName: string;
}

function responseKey(field: FieldNode): string {
  return field.alias?.value ?? field.name.value;
}

function gateDirectives(directives: readonly DirectiveNode[] | undefined): DirectiveNode[] {
  const seen = new Set<string>();
  return (directives ?? []).filter(directive => {
    if (!isSkipOrIncludeDirective(directive)) {
      return false;
    }
    const key = skipIncludeGateKey(directive);
    if (seen.has(key) || key === 'include:true' || key === 'skip:false') {
      return false;
    }
    seen.add(key);
    return true;
  });
}

function otherDirectives(directives: readonly DirectiveNode[] | undefined): DirectiveNode[] {
  return (directives ?? []).filter(directive => !isSkipOrIncludeDirective(directive));
}

function withDirectives<T extends SelectionNode>(sel: T, directives: DirectiveNode[]): T {
  return { ...sel, directives: directives.length ? directives : undefined };
}

function hasSameName(directives: readonly DirectiveNode[], directive: DirectiveNode): boolean {
  return directives.some(other => other.name.value === directive.name.value);
}

/** The selections with `gates` on each of them. */
function withGates(
  selections: readonly SelectionNode[],
  gates: readonly DirectiveNode[],
): readonly SelectionNode[] {
  if (!gates.length) {
    return selections;
  }
  // A condition on the field itself lets the planner load what `@requires`
  // needs for it in the first request.
  if (gates.length > 1) {
    return wrapSelectionsWithGateDirectives(selections, gates).selections;
  }
  const gate = gates[0]!;
  return selections.flatMap((sel): SelectionNode[] => {
    const own = sel.directives ?? [];
    if (
      own.some(
        d => isSkipOrIncludeDirective(d) && skipIncludeGateKey(d) === skipIncludeGateKey(gate),
      )
    ) {
      return [sel];
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD || hasSameName(own, gate)) {
      return [...wrapSelectionsWithGateDirectives([sel], gates).selections];
    }
    return [withDirectives(sel, [...own, gate])];
  });
}

/**
 * Adds `selections` under `gates` to `base`. When both select the same object,
 * the conditions move further inside: `reviews { book { id } }` and
 * `book { title }` under `$a` become `reviews { book { id title @include(if: $a) } }`.
 */
function mergeGated(
  base: FieldNode,
  selections: readonly SelectionNode[],
  gates: readonly DirectiveNode[],
  parentTypeName: string | undefined,
  ctx: JoinContext,
): FieldNode {
  const parent = parentTypeName ? ctx.schema.getType(parentTypeName) : undefined;
  const field =
    isObjectType(parent) || isInterfaceType(parent) ? parent.getFields()[base.name.value] : null;
  const type = field ? getNamedType(field.type) : undefined;
  const unwrap = (list: readonly SelectionNode[]): SelectionNode[] =>
    list.flatMap(sel => {
      if (sel.kind !== Kind.INLINE_FRAGMENT || sel.directives?.length) {
        return [sel];
      }
      const condition = sel.typeCondition?.name.value;
      return condition == null || (isObjectType(type) && condition === type.name)
        ? unwrap(sel.selectionSet.selections)
        : [sel];
    });
  const merged = unwrap(base.selectionSet!.selections);
  const rest: SelectionNode[] = [];
  for (const sel of unwrap(selections)) {
    if (sel.kind === Kind.FIELD && sel.selectionSet && !otherDirectives(sel.directives).length) {
      const key = fieldNodeKey(sel);
      const index = merged.findIndex(
        m => m.kind === Kind.FIELD && m.selectionSet != null && fieldNodeKey(m) === key,
      );
      const existing = merged[index] as FieldNode | undefined;
      if (existing && !otherDirectives(existing.directives).length) {
        const directives = [...gates, ...(sel.directives ?? [])];
        const own = gatesOf(directives);
        if (own == null) {
          continue;
        }
        const present = gatesOf(existing.directives);
        if (present && isSubset(present, own)) {
          const extra = gateDirectives(directives).filter(d => !present.has(skipIncludeGateKey(d)));
          merged[index] = mergeGated(existing, sel.selectionSet.selections, extra, type?.name, ctx);
          continue;
        }
      }
    }
    rest.push(sel);
  }
  const left = { ...base, selectionSet: selectionSetOf(merged) };
  return rest.length
    ? mergeFieldNodes(left, { ...base, selectionSet: selectionSetOf(withGates(rest, gates)) })
    : left;
}

/**
 * `maker { id }` and `maker @include(if: $a) { area }` as one selection,
 * `maker { id area @include(if: $a) }`. Occurrences with independent
 * conditions stay apart.
 */
export function joinGatedOccurrences(
  occurrences: readonly FieldNode[],
  ctx: JoinContext,
): FieldNode[] {
  const first = occurrences[0]!;
  const base = gatesOf(first.directives)!;
  if (
    occurrences.length < 2 ||
    occurrences.some(
      occ =>
        !occ.selectionSet ||
        otherDirectives(occ.directives).length ||
        !isSubset(base, gatesOf(occ.directives)!),
    )
  ) {
    return [...occurrences];
  }
  return [
    occurrences.slice(1).reduce(
      (joined, occ) =>
        mergeGated(
          joined,
          occ.selectionSet!.selections,
          gateDirectives(occ.directives).filter(d => !base.has(skipIncludeGateKey(d))),
          ctx.typeName,
          ctx,
        ),
      first,
    ),
  ];
}

function occurrencesOf(
  field: FieldNode,
  separated: ReadonlyMap<string, readonly FieldNode[]>,
): readonly FieldNode[] | undefined {
  const occurrences = separated.get(responseKey(field));
  return occurrences && fieldNodeKey(occurrences[0]!) === fieldNodeKey(field)
    ? occurrences
    : undefined;
}

/** Keeps one `@include` and one `@skip` on each path, because GraphQL allows no more. */
function limitGates(
  selections: readonly SelectionNode[],
  outer: readonly DirectiveNode[] = [],
  dropped: ReadonlySet<string> = new Set(),
): SelectionNode[] {
  return selections.map(sel => {
    const own = sel.directives ?? [];
    const kept = own.filter(
      d =>
        !isSkipOrIncludeDirective(d) ||
        (!dropped.has(skipIncludeGateKey(d)) && !hasSameName(outer, d)),
    );
    const next = kept.length === own.length ? sel : withDirectives(sel, kept);
    return next.kind === Kind.INLINE_FRAGMENT
      ? {
          ...next,
          selectionSet: selectionSetOf(
            limitGates(next.selectionSet.selections, [...outer, ...gateDirectives(kept)], dropped),
          ),
        }
      : next;
  });
}

function repeatedGates(directives: readonly DirectiveNode[]): DirectiveNode[] {
  return directives.filter((d, i) => hasSameName(directives.slice(0, i), d));
}

/**
 * Joined remainders that had two `@include` or two `@skip` on one path, with
 * the remainder as it was and the conditions taken off all of its selections.
 */
export const limitedRemainders = new WeakMap<
  SelectionNode,
  { original: FieldNode; gates: readonly DirectiveNode[] }
>();

function hoistRepeatedGates(field: FieldNode, fragments: Fragments): FieldNode {
  const children = flattenToFieldNodes(field.selectionSet!.selections, fragments).filter(
    child => child.name.value !== '__typename',
  );
  const gates = children.map(child => gateDirectives(child.directives));
  if (!gates.some(list => repeatedGates(list).length)) {
    return field;
  }
  const shared = gates[0]!.filter(d =>
    gates.every(list => list.some(e => skipIncludeGateKey(e) === skipIncludeGateKey(d))),
  );
  const hoisted = ['include', 'skip'].flatMap(name => {
    const most = Math.max(...gates.map(list => list.filter(d => d.name.value === name).length));
    return shared.filter(d => d.name.value === name).slice(0, Math.max(0, most - 1));
  });
  const limited = {
    ...field,
    selectionSet: selectionSetOf(
      limitGates(field.selectionSet!.selections, [], new Set(hoisted.map(skipIncludeGateKey))),
    ),
  };
  limitedRemainders.set(limited, { original: field, gates: hoisted });
  return limited;
}

/**
 * What is left to fetch below the occurrences of a separated field, as one
 * selection: `depot { zone }` and `depot @include(if: $a) { rent }` become
 * `depot { zone rent @include(if: $a) }`. The entities are the same, so one
 * request can load both parts.
 *
 * The conditions move inside even when only one part is left. The object can be
 * there through another occurrence that does not select the keys, and then the
 * request must not include it.
 */
export function joinGatedRemainders(
  selections: readonly SelectionNode[],
  separated: ReadonlyMap<string, readonly FieldNode[]>,
  ctx: JoinContext,
): readonly SelectionNode[] {
  if (!separated.size) {
    return selections;
  }
  const isJoined = (field: FieldNode): boolean =>
    field.selectionSet != null && (occurrencesOf(field, separated)?.length ?? 0) > 1;
  // Leaves are loaded by the follow-up of the root type.
  const isLeaf = (field: FieldNode): boolean => {
    const occurrences = field.selectionSet ? undefined : occurrencesOf(field, separated);
    if (!occurrences) {
      return false;
    }
    const gates = gatesOf(field.directives);
    const first = gatesOf(occurrences[0]!.directives);
    return (
      gates == null ||
      occurrences.length > 1 ||
      (first != null && first.size < gates.size && isSubset(first, gates))
    );
  };
  const others: SelectionNode[] = [];
  const joined = new Map<string, FieldNode>();
  const add = (field: FieldNode) => {
    const gates = gatesOf(field.directives);
    if (
      gates == null ||
      !collectSelected(field.selectionSet!.selections, ctx.fragments, gates).length
    ) {
      return;
    }
    const key = responseKey(field);
    const other = joined.get(key);
    const directives = gateDirectives(field.directives);
    joined.set(
      key,
      other
        ? mergeGated(other, field.selectionSet!.selections, directives, ctx.typeName, ctx)
        : {
            ...withDirectives(field, otherDirectives(field.directives)),
            selectionSet: selectionSetOf(withGates(field.selectionSet!.selections, directives)),
          },
    );
  };
  const rootType = ctx.schema.getType(ctx.typeName);
  for (const sel of selections) {
    if (sel.kind === Kind.FIELD && isJoined(sel)) {
      add(sel);
      continue;
    }
    if (sel.kind !== Kind.INLINE_FRAGMENT) {
      others.push(sel);
      continue;
    }
    const condition = sel.typeCondition?.name.value;
    const fields = stampSkipIncludeOntoFields(
      flattenToFieldNodes(sel.selectionSet.selections, ctx.fragments),
      sel.directives,
    );
    // An occurrence with two `@include` conditions comes back as a fragment
    // with one of them around the field.
    if (condition == null) {
      fields.filter(isJoined).forEach(add);
      continue;
    }
    if (
      condition !== ctx.typeName ||
      !isObjectType(rootType) ||
      otherDirectives(sel.directives).length
    ) {
      others.push(sel);
      continue;
    }
    const taken = fields.filter(field => isJoined(field) || isLeaf(field));
    if (!taken.length) {
      others.push(sel);
      continue;
    }
    taken.filter(isJoined).forEach(add);
    const rest = fields.filter(field => !taken.includes(field));
    if (rest.length) {
      others.push({ ...sel, directives: undefined, selectionSet: selectionSetOf(rest) });
    }
  }
  // Last, so that they can share a request with the fields planned after them.
  return [
    ...others,
    ...[...joined.values()].map(field => hoistRepeatedGates(field, ctx.fragments)),
  ];
}

/** The fields to load after the root request, with the separated ones joined. */
export function joinGatedFollowUps(
  fields: FieldNode[],
  separated: ReadonlyMap<string, readonly FieldNode[]>,
  ctx: JoinContext,
): FieldNode[] {
  if (!separated.size) {
    return fields;
  }
  const done = new Set<string>();
  return fields.flatMap(field => {
    const occurrences = occurrencesOf(field, separated);
    if (!occurrences) {
      return [field];
    }
    const key = responseKey(field);
    if (done.has(key)) {
      return [];
    }
    done.add(key);
    return joinGatedOccurrences(occurrences, ctx).map(occ => {
      const gates = gateDirectives(occ.directives);
      return occurrences.length === 1 && repeatedGates(gates).length
        ? withDirectives(occ, [
            ...otherDirectives(occ.directives),
            ...gates.filter((d, i) => !hasSameName(gates.slice(0, i), d)),
          ])
        : occ;
    });
  });
}

/**
 * The selections without the separated fields at the top and without the
 * occurrences in fragments that another occurrence already covers.
 */
export function withoutSeparated(
  selections: readonly SelectionNode[],
  separated: ReadonlyMap<string, readonly FieldNode[]>,
  outer?: readonly DirectiveNode[],
): readonly SelectionNode[] {
  if (!separated.size) {
    return selections;
  }
  return selections.flatMap((sel): SelectionNode[] => {
    if (sel.kind === Kind.FIELD) {
      const occurrences = occurrencesOf(sel, separated);
      if (!occurrences) {
        return [sel];
      }
      if (!outer) {
        return [];
      }
      const gates = gatesOf([...outer, ...(sel.directives ?? [])]);
      const first = gatesOf(occurrences[0]!.directives);
      const covered =
        gates == null ||
        (occurrences.length === 1 &&
          first != null &&
          first.size < gates.size &&
          isSubset(first, gates));
      return covered ? [] : [sel];
    }
    if (sel.kind !== Kind.INLINE_FRAGMENT || otherDirectives(sel.directives).length) {
      return [sel];
    }
    const inner = sel.selectionSet.selections;
    const rest = withoutSeparated(inner, separated, [...(outer ?? []), ...(sel.directives ?? [])]);
    if (rest.length === inner.length && rest.every((child, i) => child === inner[i])) {
      return [sel];
    }
    return rest.length ? [{ ...sel, selectionSet: selectionSetOf(rest) }] : [];
  });
}
