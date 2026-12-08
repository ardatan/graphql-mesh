import type { FieldNode, SelectionNode, SelectionSetNode } from 'graphql';
import { Kind } from 'graphql';

/** Prefixed response keys injected for gateway `@pubsubPublish` key hydration. */
export const PUBSUB_PUBLISH_KEY_ALIAS_PREFIX = '__pubsubPublishKey_';
/** Aliased `__typename` injected for abstract/concrete key materialization. */
export const PUBSUB_PUBLISH_TYPENAME_ALIAS = '__pubsubPublishTypename';

/**
 * Encode a top-level injected key alias.
 * Uses `len_typeName_field` (valid GraphQL Name chars) so type names that end
 * with `_` cannot shift the field name the way `Type__field` could.
 */
export function encodePubSubPublishKeyAlias(
  keyAliasPrefix: string,
  typeName: string,
  fieldName: string,
): string {
  return `${keyAliasPrefix}${typeName.length}_${typeName}_${fieldName}`;
}

/** Decode a top-level injected key alias into its GraphQL field name, or null. */
export function decodePubSubPublishKeyAlias(key: string, keyAliasPrefix: string): string | null {
  if (!key.startsWith(keyAliasPrefix)) {
    return null;
  }
  const rest = key.slice(keyAliasPrefix.length);
  const firstSep = rest.indexOf('_');
  if (firstSep <= 0) {
    // Nested aliases: `__pubsubPublishKey_<field>` (no type segment).
    return /^[_A-Za-z]\w*$/.test(rest) ? rest : null;
  }
  const lenStr = rest.slice(0, firstSep);
  if (!/^\d+$/.test(lenStr)) {
    // Nested aliases whose field name contains `_`.
    return /^[_A-Za-z]\w*$/.test(rest) ? rest : null;
  }
  const len = Number(lenStr);
  if (!Number.isInteger(len) || len <= 0) {
    return null;
  }
  const afterLen = rest.slice(firstSep + 1);
  if (afterLen.length < len + 1 || afterLen[len] !== '_') {
    return null;
  }
  return afterLen.slice(len + 1) || null;
}

export type PubSubEntityResolutionMap = Map<string, Record<string, SelectionSetNode>>;

export type InjectPubSubPublishKeysResult = {
  document: DocumentNode;
  didInject: boolean;
  keyAliasPrefix: string;
  typenameAlias: string;
};

export function mergeFieldSelectionNodes(existing: FieldNode, incoming: FieldNode): FieldNode {
  if (!existing.selectionSet && !incoming.selectionSet) {
    return incoming;
  }
  const sets = [existing.selectionSet, incoming.selectionSet].filter(
    (set): set is SelectionSetNode => set != null,
  );
  const mergedSet = mergeSelectionSets(sets);
  return {
    ...incoming,
    ...(mergedSet ? { selectionSet: mergedSet } : {}),
  };
}

export function mergeSelectionSets(sets: SelectionSetNode[]): SelectionSetNode | undefined {
  if (!sets.length) {
    return undefined;
  }
  if (sets.length === 1) {
    return sets[0];
  }
  const fieldByResponseKey = new Map<string, FieldNode>();
  const otherSelections: SelectionNode[] = [];
  for (const set of sets) {
    for (const sel of set.selections) {
      if (sel.kind === Kind.FIELD) {
        const responseKey = sel.alias?.value ?? sel.name.value;
        const prev = fieldByResponseKey.get(responseKey);
        fieldByResponseKey.set(responseKey, prev ? mergeFieldSelectionNodes(prev, sel) : sel);
      } else {
        otherSelections.push(sel);
      }
    }
  }
  return {
    kind: Kind.SELECTION_SET,
    selections: [...fieldByResponseKey.values(), ...otherSelections],
  };
}

/** Deep-merge plain objects; `incoming` wins on scalar / conflicting leaves. */
export function mergePreferIncoming(existing: unknown, incoming: unknown): unknown {
  if (Array.isArray(existing) || Array.isArray(incoming)) {
    return incoming;
  }
  if (
    existing &&
    incoming &&
    typeof existing === 'object' &&
    typeof incoming === 'object' &&
    Object.getPrototypeOf(existing) === Object.prototype &&
    Object.getPrototypeOf(incoming) === Object.prototype
  ) {
    const left = existing as Record<string, unknown>;
    const right = incoming as Record<string, unknown>;
    const out: Record<string, unknown> = { ...left };
    for (const key of Object.keys(right)) {
      out[key] = key in left ? mergePreferIncoming(left[key], right[key]) : right[key];
    }
    return out;
  }
  return incoming;
}
