import { Kind, type SelectionNode, type SelectionSetNode } from 'graphql';

/** Cheap selection-set identity for nested plan cache keys. */
export function selectionCacheKey(selectionSet: SelectionSetNode): string {
  const parts: string[] = [];
  const walk = (sels: readonly SelectionNode[]) => {
    for (const s of sels) {
      if (s.kind === Kind.FIELD) {
        parts.push(`${s.alias?.value ?? ''}:${s.name.value}`);
        if (s.selectionSet) {
          walk(s.selectionSet.selections);
        }
      } else if (s.kind === Kind.INLINE_FRAGMENT) {
        parts.push(`...${s.typeCondition?.name.value ?? ''}`);
        walk(s.selectionSet.selections);
      } else if (s.kind === Kind.FRAGMENT_SPREAD) {
        parts.push(`...${s.name.value}`);
      }
    }
  };
  walk(selectionSet.selections);
  return parts.join('|');
}
