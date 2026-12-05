/**
 * Per-write ownership is embedded in index key names (after the last `::`) so invalidation
 * can delete the exact keys discovered in phase 1 without a get-then-delete race.
 *
 * Forward and reverse indexes use distinct namespaces (`fwd` / `rev`) so a custom response
 * ID that looks like `$tag.*` cannot make a reverse key match a tag forward-prefix lookup.
 *
 * Legacy keys without a namespace or `::` owner remain discoverable for cleanup.
 */
export const RESPONSE_INDEX_OWNER_SEP = '::';
export const RESPONSE_FORWARD_INDEX_NS = 'fwd';
export const RESPONSE_REVERSE_INDEX_NS = 'rev';

export function buildResponseForwardIndexKey(
  entryId: string,
  responseId: string,
  owner: string,
): string {
  return `response-cache:${RESPONSE_FORWARD_INDEX_NS}:${entryId}:${responseId}${RESPONSE_INDEX_OWNER_SEP}${owner}`;
}

export function buildResponseReverseIndexKey(
  responseId: string,
  entryId: string,
  owner: string,
): string {
  return `response-cache:${RESPONSE_REVERSE_INDEX_NS}:${responseId}:${entryId}${RESPONSE_INDEX_OWNER_SEP}${owner}`;
}

export function getResponseForwardIndexPrefix(entryId: string): string {
  return `response-cache:${RESPONSE_FORWARD_INDEX_NS}:${entryId}:`;
}

export function getResponseReverseIndexPrefix(responseId: string): string {
  return `response-cache:${RESPONSE_REVERSE_INDEX_NS}:${responseId}:`;
}

/** Legacy forward prefix used before namespaced index keys. */
export function getLegacyResponseForwardIndexPrefix(entryId: string): string {
  return `response-cache:${entryId}:`;
}

/** Legacy reverse prefix used before namespaced index keys. */
export function getLegacyResponseReverseIndexPrefix(responseId: string): string {
  return `response-cache:${responseId}:`;
}

function splitOwnerSuffix(rest: string): { id: string; owner?: string } | undefined {
  if (!rest) {
    return undefined;
  }
  // Split on the last `::` so response IDs that contain `::` (e.g. `catalog::latest`)
  // remain intact; the owner is always the final segment.
  const sep = rest.lastIndexOf(RESPONSE_INDEX_OWNER_SEP);
  if (sep === -1) {
    return { id: rest };
  }
  const id = rest.slice(0, sep);
  const owner = rest.slice(sep + RESPONSE_INDEX_OWNER_SEP.length);
  if (!id) {
    return undefined;
  }
  return owner ? { id, owner } : { id };
}

export function parseForwardIndexKey(
  entryId: string,
  key: string,
): { responseId: string; owner?: string } | undefined {
  const namespacedPrefix = getResponseForwardIndexPrefix(entryId);
  const legacyPrefix = getLegacyResponseForwardIndexPrefix(entryId);
  let rest: string | undefined;
  if (key.startsWith(namespacedPrefix)) {
    rest = key.slice(namespacedPrefix.length);
  } else if (key.startsWith(legacyPrefix)) {
    rest = key.slice(legacyPrefix.length);
  } else {
    return undefined;
  }
  const split = splitOwnerSuffix(rest);
  if (!split) {
    return undefined;
  }
  return { responseId: split.id, owner: split.owner };
}

export function parseReverseIndexKey(
  responseId: string,
  key: string,
): { entryId: string; owner?: string } | undefined {
  const namespacedPrefix = getResponseReverseIndexPrefix(responseId);
  const legacyPrefix = getLegacyResponseReverseIndexPrefix(responseId);
  let rest: string | undefined;
  if (key.startsWith(namespacedPrefix)) {
    rest = key.slice(namespacedPrefix.length);
  } else if (key.startsWith(legacyPrefix)) {
    rest = key.slice(legacyPrefix.length);
  } else {
    return undefined;
  }
  const split = splitOwnerSuffix(rest);
  if (!split) {
    return undefined;
  }
  return { entryId: split.id, owner: split.owner };
}

export function parseResponseIdFromIndexSuffix(suffix: string): string {
  const split = splitOwnerSuffix(suffix);
  return split?.id ?? '';
}
