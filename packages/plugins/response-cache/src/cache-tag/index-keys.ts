/**
 * Per-write ownership is embedded in index key names (after `::`) so invalidation can
 * delete the exact keys discovered in phase 1 without a get-then-delete race on a
 * shared key that a replacement response may overwrite.
 *
 * Legacy keys without `::` (pre-ownership) remain discoverable and are cleaned up
 * unconditionally when found.
 */
export const RESPONSE_INDEX_OWNER_SEP = '::';

export function buildResponseForwardIndexKey(
  entryId: string,
  responseId: string,
  owner: string,
): string {
  return `response-cache:${entryId}:${responseId}${RESPONSE_INDEX_OWNER_SEP}${owner}`;
}

export function buildResponseReverseIndexKey(
  responseId: string,
  entryId: string,
  owner: string,
): string {
  return `response-cache:${responseId}:${entryId}${RESPONSE_INDEX_OWNER_SEP}${owner}`;
}

export function parseForwardIndexKey(
  entryId: string,
  key: string,
): { responseId: string; owner?: string } | undefined {
  const prefix = `response-cache:${entryId}:`;
  if (!key.startsWith(prefix)) {
    return undefined;
  }
  const rest = key.slice(prefix.length);
  if (!rest) {
    return undefined;
  }
  const sep = rest.indexOf(RESPONSE_INDEX_OWNER_SEP);
  if (sep === -1) {
    return { responseId: rest };
  }
  const responseId = rest.slice(0, sep);
  const owner = rest.slice(sep + RESPONSE_INDEX_OWNER_SEP.length);
  if (!responseId) {
    return undefined;
  }
  return owner ? { responseId, owner } : { responseId };
}

export function parseReverseIndexKey(
  responseId: string,
  key: string,
): { entryId: string; owner?: string } | undefined {
  const prefix = `response-cache:${responseId}:`;
  if (!key.startsWith(prefix)) {
    return undefined;
  }
  const rest = key.slice(prefix.length);
  if (!rest) {
    return undefined;
  }
  const sep = rest.indexOf(RESPONSE_INDEX_OWNER_SEP);
  if (sep === -1) {
    return { entryId: rest };
  }
  const entryId = rest.slice(0, sep);
  const owner = rest.slice(sep + RESPONSE_INDEX_OWNER_SEP.length);
  if (!entryId) {
    return undefined;
  }
  return owner ? { entryId, owner } : { entryId };
}

export function parseResponseIdFromIndexSuffix(suffix: string): string {
  const sep = suffix.indexOf(RESPONSE_INDEX_OWNER_SEP);
  return sep === -1 ? suffix : suffix.slice(0, sep);
}
