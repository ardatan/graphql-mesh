import { Kind, type FieldNode, type InlineFragmentNode, type SelectionNode } from 'graphql';
import { directivesIdentity } from '../optimize/fetchKeys.js';
import { fieldNodeKey } from './fieldNodeKey.js';
import { isSkipOrIncludeDirective } from './mergeFieldsOccupancy.js';
import { wrapFieldWithSkipIncludeGates } from './mergeKeyInject.js';
import { selectionSetOf } from './setBasics.js';

/** Merge two field nodes that share a response key (union nested selections). */

export function mergeFieldNodes(existing: FieldNode, incoming: FieldNode): FieldNode {
  if (!incoming.selectionSet) {
    // Prefer the existing leaf when both are leaves. Independently gated
    // occurrences must not reach here as a single merge — callers wrap them
    // into separate gated inline fragments (true OR) instead of stripping
    // gates (unconditional fetch when both are false).
    return existing.selectionSet ? existing : incoming;
  }
  if (!existing.selectionSet) {
    return incoming;
  }
  const merged: SelectionNode[] = [];
  const push = (sel: SelectionNode) => {
    if (sel.kind === Kind.FIELD) {
      const responseKey = sel.alias?.value ?? sel.name.value;
      const selGates = (sel.directives ?? []).filter(isSkipOrIncludeDirective);
      const selGateId = directivesIdentity(selGates);
      // Same response key + different skip/include → wrap both so they stay
      // as sibling gated fragments (OR). Duplicate response-key fields are
      // invalid GraphQL; stripping gates would over-fetch when both are false.
      const conflictIdx = merged.findIndex(m => {
        if (m.kind !== Kind.FIELD) {
          return false;
        }
        if ((m.alias?.value ?? m.name.value) !== responseKey) {
          return false;
        }
        const prevGates = (m.directives ?? []).filter(isSkipOrIncludeDirective);
        return (
          directivesIdentity(prevGates) !== selGateId &&
          (prevGates.length > 0 || selGates.length > 0)
        );
      });
      if (conflictIdx >= 0) {
        const prev = merged[conflictIdx] as FieldNode;
        merged[conflictIdx] = wrapFieldWithSkipIncludeGates(prev);
        merged.push(wrapFieldWithSkipIncludeGates(sel));
        return;
      }
      // Keep independently gated siblings with identical gate sets merged.
      const key = `${responseKey}:${directivesIdentity(sel.directives)}`;
      const idx = merged.findIndex(
        m =>
          m.kind === Kind.FIELD &&
          `${m.alias?.value ?? m.name.value}:${directivesIdentity(m.directives)}` === key,
      );
      if (idx >= 0) {
        merged[idx] = mergeFieldNodes(merged[idx] as FieldNode, sel);
        return;
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      // Self-merge of a field (client selection plus the same dependency node)
      // used to append the fragment twice. Same type condition and directives
      // are one fragment; nested fields still merge by response key.
      const cond = sel.typeCondition?.name.value ?? '';
      const dirKey = directivesIdentity(sel.directives);
      const idx = merged.findIndex(
        m =>
          m.kind === Kind.INLINE_FRAGMENT &&
          (m.typeCondition?.name.value ?? '') === cond &&
          directivesIdentity(m.directives) === dirKey,
      );
      if (idx >= 0) {
        const prev = merged[idx] as InlineFragmentNode;
        const combined = mergeFieldNodes(
          {
            kind: Kind.FIELD,
            name: { kind: Kind.NAME, value: '__fragment__' },
            selectionSet: prev.selectionSet,
          },
          {
            kind: Kind.FIELD,
            name: { kind: Kind.NAME, value: '__fragment__' },
            selectionSet: sel.selectionSet,
          },
        );
        merged[idx] = {
          ...prev,
          selectionSet: combined.selectionSet ?? prev.selectionSet,
        };
        return;
      }
    }
    merged.push(sel);
  };
  for (const sel of existing.selectionSet.selections) {
    push(sel);
  }
  for (const sel of incoming.selectionSet.selections) {
    push(sel);
  }
  return {
    ...existing,
    selectionSet: selectionSetOf(merged),
    directives: existing.directives?.length ? existing.directives : incoming.directives,
  };
}

/**
 * Collapse same alias/name/args FieldNodes from overlapping fragments into one
 * (e.g. `bookings { id }` + `bookings { customer }` → single merged selection).
 * Island execute overwrites by response key, so unmerged duplicates lose leaves.
 */
export function mergeFieldNodesByResponseKey(fieldNodes: readonly FieldNode[]): FieldNode[] {
  if (fieldNodes.length < 2) {
    return fieldNodes.length ? [...fieldNodes] : [];
  }
  const byKey = new Map<string, FieldNode>();
  const order: string[] = [];
  for (const fn of fieldNodes) {
    // Keep skip/include gate identity in the key so
    // `badge @include(if: $a)` and `badge @include(if: $b)` stay distinct
    // until Island coalesce can OR their runIf (response-key-only merge would
    // keep only the second gate and skip when $a && !$b).
    const key = `${fieldNodeKey(fn)}:${directivesIdentity(fn.directives)}`;
    const prev = byKey.get(key);
    if (prev) {
      byKey.set(key, mergeFieldNodes(prev, fn));
    } else {
      byKey.set(key, fn);
      order.push(key);
    }
  }
  return order.map(k => byKey.get(k)!);
}
