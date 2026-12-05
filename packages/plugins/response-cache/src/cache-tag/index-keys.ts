/**
 * Per-write ownership is embedded in index key names (after the last `::`) so invalidation
 * can delete the exact keys discovered in phase 1 without a get-then-delete race.
 *
 * Forward and reverse indexes use distinct namespaces (`fwd` / `rev`) so a custom response
 * ID that looks like `$tag.*` cannot make a reverse key match a tag forward-prefix lookup.
 *
 * Legacy keys without a namespace remain discoverable for cleanup, but a custom response
 * payload such as `response-cache:$tag.blue:catalog` shares the legacy forward prefix for
 * tag `blue`. Callers must not treat prefix matches as indexes unless the stored value is
 * verified as an index entry (`{ o: string }` or the pre-upgrade empty `{}` marker).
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

/** Set key holding high-fanout forward membership for one entry id (tag or entity). */
export function getResponseForwardSetKey(entryId: string): string {
  return `response-cache:set:${RESPONSE_FORWARD_INDEX_NS}:${entryId}`;
}

export function buildForwardSetMember(responseId: string, owner: string): string {
  return `${responseId}${RESPONSE_INDEX_OWNER_SEP}${owner}`;
}

export function parseForwardSetMember(
  member: string,
): { responseId: string; owner: string } | undefined {
  const sep = member.lastIndexOf(RESPONSE_INDEX_OWNER_SEP);
  if (sep === -1) {
    return undefined;
  }
  const responseId = member.slice(0, sep);
  const owner = member.slice(sep + RESPONSE_INDEX_OWNER_SEP.length);
  // Yoga accepts `''` as a cache key; owned set members may therefore use an empty response id.
  if (!owner) {
    return undefined;
  }
  return { responseId, owner };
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
  if (!owner) {
    // Trailing `::` without an owner: treat as an unowned id when the id is present.
    return id ? { id } : undefined;
  }
  // Yoga accepts `''` as a cache key; owned indexes may therefore use an empty response id.
  return { id, owner };
}

export type ParsedForwardIndexKey = {
  responseId: string;
  owner?: string;
  /** True when the key matched the pre-namespace forward prefix. */
  legacy: boolean;
};

/**
 * Returns true when a stored value looks like a response-index marker, not an ExecutionResult.
 * Accepts the current ownership marker (`{ o: string }`) and the pre-upgrade entity marker (`{}`).
 */
export function isResponseIndexEntryValue(value: unknown): boolean {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const record = value as { o?: unknown };
  if (typeof record.o === 'string') {
    return true;
  }
  return Object.keys(value as object).length === 0;
}

export function parseForwardIndexKey(
  entryId: string,
  key: string,
): ParsedForwardIndexKey | undefined {
  const namespacedPrefix = getResponseForwardIndexPrefix(entryId);
  const legacyPrefix = getLegacyResponseForwardIndexPrefix(entryId);
  let rest: string | undefined;
  let legacy = false;
  if (key.startsWith(namespacedPrefix)) {
    rest = key.slice(namespacedPrefix.length);
  } else if (key.startsWith(legacyPrefix)) {
    rest = key.slice(legacyPrefix.length);
    legacy = true;
  } else {
    return undefined;
  }
  const split = splitOwnerSuffix(rest);
  if (!split) {
    return undefined;
  }
  return { responseId: split.id, owner: split.owner, legacy };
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
