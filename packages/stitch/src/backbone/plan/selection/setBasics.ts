import {
  Kind,
  type DirectiveNode,
  type FieldNode,
  type SelectionNode,
  type SelectionSetNode,
  type ValueNode,
} from 'graphql';
import {
  createStitchTypenameField,
  isMarkedPlannerStitchTypenameInject,
  STITCH_TYPENAME_RESPONSE_KEY,
} from '../../execute/runtimeTypename.js';
import { fieldToSelectionNestingSkipInclude } from './runIfGates.js';

/** Fingerprint a gate argument value without AST `print` (plan hot path). */
function valueGateKey(v: ValueNode): string {
  switch (v.kind) {
    case Kind.VARIABLE:
      return `$${v.name.value}`;
    case Kind.BOOLEAN:
      return v.value ? 'true' : 'false';
    case Kind.INT:
    case Kind.FLOAT:
    case Kind.STRING:
    case Kind.ENUM:
      return String(v.value);
    case Kind.NULL:
      return 'null';
    case Kind.LIST:
      return `[${v.values.map(valueGateKey).join(',')}]`;
    case Kind.OBJECT:
      return `{${v.fields.map(f => `${f.name.value}:${valueGateKey(f.value)}`).join(',')}}`;
    default:
      return '?';
  }
}

export const TYPENAME_FIELD = Object.freeze<FieldNode>({
  kind: Kind.FIELD,
  name: { kind: Kind.NAME, value: '__typename' },
});

export function selectionSetOf(selections: readonly SelectionNode[]): SelectionSetNode {
  // Nest repeated @skip/@include into inline-fragment scopes so stamped
  // same-name gates stay valid GraphQL (non-repeatable on one location).
  return {
    kind: Kind.SELECTION_SET,
    selections: selections.map(sel =>
      sel.kind === Kind.FIELD ? fieldToSelectionNestingSkipInclude(sel) : sel,
    ),
  };
}

function hasSkipOrInclude(dirs: readonly DirectiveNode[] | undefined): boolean {
  if (dirs == null || dirs.length === 0) {
    return false;
  }
  for (const d of dirs) {
    const n = d.name.value;
    if (n === 'skip' || n === 'include') {
      return true;
    }
  }
  return false;
}

/**
 * Walk direct fields and same-scope inline fragments. Does not descend into
 * nested field selection sets. Optional `unconditionalOnly` skips gated fields
 * and fragments (`@skip` / `@include`).
 */
function forEachSameScopeField(
  selectionSet: SelectionSetNode,
  visit: (field: FieldNode) => boolean | void,
  unconditionalOnly = false,
): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (unconditionalOnly && hasSkipOrInclude(sel.directives)) {
        continue;
      }
      if (visit(sel) === true) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet != null) {
      if (unconditionalOnly && hasSkipOrInclude(sel.directives)) {
        continue;
      }
      if (forEachSameScopeField(sel.selectionSet, visit, unconditionalOnly)) {
        return true;
      }
    }
  }
  return false;
}

function selectionSetOwnsResponseKey(selectionSet: SelectionSetNode, responseKey: string): boolean {
  return forEachSameScopeField(
    selectionSet,
    field => (field.alias?.value ?? field.name.value) === responseKey,
  );
}

/**
 * True when a covering unconditional typename meta-field is present: direct
 * fields or untyped inline fragments (gate wrappers). Typenames only inside
 * `@skip`/`@include` or type-conditioned member fragments do not count.
 */
function hasCoveringUnconditionalField(
  selectionSet: SelectionSetNode,
  visit: (field: FieldNode) => boolean,
): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (hasSkipOrInclude(sel.directives)) {
        continue;
      }
      if (visit(sel)) {
        return true;
      }
      continue;
    }
    if (
      sel.kind === Kind.INLINE_FRAGMENT &&
      sel.typeCondition == null &&
      sel.selectionSet != null
    ) {
      if (hasSkipOrInclude(sel.directives)) {
        continue;
      }
      if (hasCoveringUnconditionalField(sel.selectionSet, visit)) {
        return true;
      }
    }
  }
  return false;
}

function hasUnconditionalCanonicalTypename(selectionSet: SelectionSetNode): boolean {
  return hasCoveringUnconditionalField(
    selectionSet,
    field =>
      field.name.value === '__typename' &&
      (field.alias == null || field.alias.value === '__typename'),
  );
}

/** Marked planner inject only counts when it covers every runtime type. */
function hasCoveringPlannerStitchTypename(selectionSet: SelectionSetNode): boolean {
  return hasCoveringUnconditionalField(selectionSet, field =>
    isMarkedPlannerStitchTypenameInject(field),
  );
}

/** Collision-free response key for a planner-injected private typename. */
function allocateStitchTypenameAlias(
  selectionSet: SelectionSetNode,
  reservedResponseKeys?: ReadonlySet<string>,
): string {
  const taken = (key: string): boolean =>
    selectionSetOwnsResponseKey(selectionSet, key) || (reservedResponseKeys?.has(key) ?? false);
  if (!taken(STITCH_TYPENAME_RESPONSE_KEY)) {
    return STITCH_TYPENAME_RESPONSE_KEY;
  }
  let n = 2;
  while (taken(`${STITCH_TYPENAME_RESPONSE_KEY}_${n}`)) {
    n += 1;
  }
  return `${STITCH_TYPENAME_RESPONSE_KEY}_${n}`;
}

/**
 * Ensure a concrete typename selection is present.
 *
 * @param reservedResponseKeys - Response keys already claimed by sibling
 *   occurrences of the same parent field (gated duplicates). Allocation must
 *   avoid colliding with those keys so merged same-key selections stay valid.
 */
export function ensureTypename(
  selectionSet: SelectionSetNode,
  reservedResponseKeys?: ReadonlySet<string>,
): SelectionSetNode {
  if (
    hasUnconditionalCanonicalTypename(selectionSet) ||
    hasCoveringPlannerStitchTypename(selectionSet)
  ) {
    return selectionSet;
  }
  // Client (or fragment) already owns the `__typename` response key via a
  // non-meta field — inject under a collision-free planner-marked alias.
  // Also alias when a sibling reserved `__typename` (client-owned only;
  // partition omits canonical meta `__typename` from the reserved set so
  // common queries still get a plain inject and stay off the stamp path).
  if (
    selectionSetOwnsResponseKey(selectionSet, '__typename') ||
    reservedResponseKeys?.has('__typename')
  ) {
    return selectionSetOf([
      createStitchTypenameField(allocateStitchTypenameAlias(selectionSet, reservedResponseKeys)),
      ...selectionSet.selections,
    ]);
  }
  return selectionSetOf([TYPENAME_FIELD, ...selectionSet.selections]);
}

/**
 * Cheap gate fingerprint (no AST `print` on the common @include/@skip path).
 * Distinguishes independently gated same-key fields without plan-time print tax.
 */
export function directivesGateKey(dirs: readonly DirectiveNode[] | undefined): string {
  if (dirs == null || dirs.length === 0) {
    return '';
  }
  let out = '';
  for (let i = 0; i < dirs.length; i++) {
    const d = dirs[i]!;
    if (i) {
      out += ' ';
    }
    out += d.name.value;
    const args = d.arguments;
    if (args == null) {
      continue;
    }
    for (const a of args) {
      out += `:${a.name.value}=${valueGateKey(a.value)}`;
    }
  }
  return out;
}

/** Stable gate fingerprint so differently gated same-key fields stay distinct. */
export function fieldGateKey(field: FieldNode): string {
  return directivesGateKey(field.directives);
}

function pushOrMergeField(next: SelectionNode[], seen: Map<string, number>, sel: FieldNode): void {
  const responseKey = sel.alias?.value ?? sel.name.value;
  // Merge only when response key AND @include/@skip gates match. Otherwise a
  // later `name @include(if:$b)` would be dropped after `name @include(if:$a)`.
  // Ungated fields keep the bare response key (master sticky plan path).
  const key =
    sel.directives != null && sel.directives.length > 0
      ? `${responseKey}\0${fieldGateKey(sel)}`
      : responseKey;
  const idx = seen.get(key);
  if (idx != null) {
    const prev = next[idx];
    if (prev?.kind === Kind.FIELD && (sel.selectionSet || prev.selectionSet)) {
      const sels = [
        ...(prev.selectionSet?.selections ?? []),
        ...(sel.selectionSet?.selections ?? []),
      ];
      next[idx] = {
        ...prev,
        selectionSet: sels.length
          ? flattenSameTypeSelections({ kind: Kind.SELECTION_SET, selections: sels })
          : undefined,
      };
    }
    return;
  }
  seen.set(key, next.length);
  next.push(sel);
}

/**
 * Expand same-type / untyped inline fragments in place and dedupe response
 * keys. Matches Router QP flat hop docs (`users{__typename id …}` instead of
 * `users{...on User{id …}__typename id}`).
 *
 * When `parentTypeName` is set, fragments on that type (or untyped) expand.
 * When omitted (nested field walks without a known return type), only untyped
 * fragments expand — typed `...on T` stay so union/interface discrimination is
 * preserved.
 */
export function flattenSameTypeSelections(
  selectionSet: SelectionSetNode,
  parentTypeName?: string,
): SelectionSetNode {
  const next: SelectionNode[] = [];
  const seen = new Map<string, number>();
  const pushSel = (sel: SelectionNode) => {
    if (sel.kind === Kind.FIELD) {
      const nested =
        sel.selectionSet != null
          ? {
              ...sel,
              // Nested fields: unknown return type → only untyped flatten.
              selectionSet: flattenSameTypeSelections(sel.selectionSet),
            }
          : sel;
      pushOrMergeField(next, seen, nested);
      return;
    }
    next.push(sel);
  };
  for (const sel of selectionSet.selections) {
    if (sel.kind !== Kind.INLINE_FRAGMENT) {
      pushSel(sel);
      continue;
    }
    const on = sel.typeCondition?.name.value;
    // Untyped always expands; typed only when parent is known and matches.
    const expand = !on || (parentTypeName != null && on === parentTypeName);
    if (!expand || (sel.directives != null && sel.directives.length > 0)) {
      next.push({
        ...sel,
        selectionSet: flattenSameTypeSelections(sel.selectionSet, on),
      });
      continue;
    }
    for (const child of flattenSameTypeSelections(sel.selectionSet, on ?? parentTypeName)
      .selections) {
      pushSel(child);
    }
  }
  return { kind: Kind.SELECTION_SET, selections: next };
}
