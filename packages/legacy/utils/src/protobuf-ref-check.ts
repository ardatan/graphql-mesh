/** A `message@Name` or `message&N` reference recorded while parsing a compact protobuf mapping. */
export type ProtoRefCheck =
  | { kind: 'named'; name: string; depth: number; container: string | null }
  | { kind: 'ancestor'; levelsUp: number; depth: number; container: string | null };

/**
 * Check `message@Name` targets exist and `message&N` ancestors are reachable.
 *
 * `depth` is the field-list nesting level inside the root mapping (`container: null`) or inside
 * a `@Name { ... }` definition. The transport resolves each named definition once, at its first
 * reference in document order, and uses that site's stack for every `message&N` inside it. This
 * walks the references the same way: a definition's ancestor budget is the stack length at its
 * first reference plus its own depth. Unreferenced definitions are never resolved, so their
 * `message&N` refs are not checked.
 */
export function checkProtoRefs(refs: ProtoRefCheck[], defs: ReadonlySet<string>): void {
  for (const ref of refs) {
    if (ref.kind === 'named' && !defs.has(ref.name)) {
      throw new Error(`unknown message@${ref.name}: no matching @${ref.name} { ... } definition`);
    }
  }

  const byContainer = new Map<string | null, ProtoRefCheck[]>();
  for (const ref of refs) {
    const list = byContainer.get(ref.container);
    if (list) list.push(ref);
    else byContainer.set(ref.container, [ref]);
  }

  const resolved = new Set<string>();
  const walk = (container: string | null, base: number): void => {
    for (const ref of byContainer.get(container) ?? []) {
      if (ref.kind === 'named') {
        if (resolved.has(ref.name)) continue;
        resolved.add(ref.name);
        walk(ref.name, base + ref.depth);
        continue;
      }
      const available = base + ref.depth;
      if (ref.levelsUp >= available) {
        throw new Error(
          `invalid message&${ref.levelsUp === 0 ? '' : ref.levelsUp}: exceeds nesting depth ${available}`,
        );
      }
    }
  };
  walk(null, 0);
}
