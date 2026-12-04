/** A `message@Name` or `message&N` reference recorded while parsing a compact protobuf mapping. */
export type ProtoRefCheck =
  | { kind: 'named'; name: string; depth: number; container: string | null }
  | { kind: 'ancestor'; levelsUp: number; depth: number; container: string | null };

/**
 * Check `message@Name` targets exist and `message&N` ancestors are reachable.
 *
 * `depth` is the field-list nesting level inside the root mapping (`container: null`) or inside
 * a `@Name { ... }` definition. A named definition resolves beneath the field list that
 * references it, so its ancestor budget is the reference-site depth plus its own depth. When a
 * definition is referenced from several places the deepest site is used. Unreferenced
 * definitions are never resolved by the transport, so their `message&N` refs are not checked.
 */
export function checkProtoRefs(refs: ProtoRefCheck[], defs: ReadonlySet<string>): void {
  const baseCache = new Map<string, number | null>();
  const visiting = new Set<string>();

  const baseOf = (container: string | null): number | null => {
    if (container === null) return 0;
    if (baseCache.has(container)) return baseCache.get(container)!;
    if (visiting.has(container)) return null;
    visiting.add(container);
    let best: number | null = null;
    for (const ref of refs) {
      if (ref.kind !== 'named' || ref.name !== container) continue;
      const siteBase = baseOf(ref.container);
      if (siteBase === null) continue;
      const siteLength = siteBase + ref.depth;
      if (best === null || siteLength > best) best = siteLength;
    }
    visiting.delete(container);
    baseCache.set(container, best);
    return best;
  };

  for (const ref of refs) {
    if (ref.kind === 'named') {
      if (!defs.has(ref.name)) {
        throw new Error(`unknown message@${ref.name}: no matching @${ref.name} { ... } definition`);
      }
      continue;
    }
    const base = baseOf(ref.container);
    if (base === null) continue;
    const available = base + ref.depth;
    if (ref.levelsUp >= available) {
      throw new Error(
        `invalid message&${ref.levelsUp === 0 ? '' : ref.levelsUp}: exceeds nesting depth ${available}`,
      );
    }
  }
}
