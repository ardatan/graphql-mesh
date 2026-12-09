import { Kind, type DirectiveNode, type FieldNode } from 'graphql';

/** Identity for `@skip`/`@include` — directive name + `if` arg (var or literal). */
export function skipIncludeGateKey(d: DirectiveNode): string {
  const arg = d.arguments?.find(a => a.name.value === 'if');
  if (arg?.value.kind === Kind.VARIABLE) {
    return `${d.name.value}:$${arg.value.name.value}`;
  }
  if (arg?.value.kind === Kind.BOOLEAN) {
    return `${d.name.value}:${arg.value.value}`;
  }
  return d.name.value;
}

/**
 * Copy parent `@skip`/`@include` onto expanded fields so fragment-spread
 * conditions survive flatten (`...Name @include(if: $a)` → `name @include(if: $a)`).
 * Needed for absorb/selectionIdentity — bare `name` would wrongly collapse `$a`/`$b`.
 *
 * Fragment + field gates both apply (AND). Same directive name with different
 * variables (e.g. `... @include(if:$outer) { badge @include(if:$inner) }`) must
 * both survive — GraphQL forbids repeating `@include` on one node, so callers
 * that emit subgraph documents must nest extras via
 * {@link fieldToSelectionNestingSkipInclude}.
 */
export function stampSkipIncludeOntoFields(
  fields: FieldNode[],
  directives: readonly DirectiveNode[] | undefined,
): FieldNode[] {
  const gates = (directives ?? []).filter(
    d => d.name.value === 'skip' || d.name.value === 'include',
  );
  if (!gates.length) {
    return fields;
  }
  return fields.map(f => {
    const existing = f.directives ?? [];
    const existingKeys = new Set(
      existing
        .filter(d => d.name.value === 'skip' || d.name.value === 'include')
        .map(skipIncludeGateKey),
    );
    const extra = gates.filter(g => !existingKeys.has(skipIncludeGateKey(g)));
    if (!extra.length) {
      return f;
    }
    return { ...f, directives: [...existing, ...extra] };
  });
}
