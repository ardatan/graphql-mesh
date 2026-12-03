import urlJoin from 'url-join';

// Picks a private-use character that does not occur in any input part, so restoring
// the marker afterwards only touches the `&` characters that were masked.
function pickAmpersandMarker(parts: string[]): string {
  for (let codePoint = 0xe000; codePoint <= 0xf8ff; codePoint++) {
    const marker = String.fromCharCode(codePoint);
    if (!parts.some(part => part.includes(marker))) {
      return marker;
    }
  }
  throw new Error('Unable to find an unused marker character to join the URL');
}

/**
 * Same as `url-join`, but keeps literal `&` characters in the path of each part.
 *
 * `url-join@6` splits everything before `#` on `/[?&]+/`, so a path such as `/a&b`
 * would turn into `/a?b`. Only the part before the first `?` or `#` of each input is
 * masked; the query string and the hash are passed through untouched.
 */
export function joinUrlPreservingPathAmpersands(...parts: string[]): string {
  const marker = pickAmpersandMarker(parts);
  const escaped = parts.map(part => {
    const queryOrHashIdx = part.search(/[?#]/);
    if (queryOrHashIdx === -1) {
      return part.replaceAll('&', marker);
    }
    return part.slice(0, queryOrHashIdx).replaceAll('&', marker) + part.slice(queryOrHashIdx);
  });
  return urlJoin(...escaped).replaceAll(marker, '&');
}
