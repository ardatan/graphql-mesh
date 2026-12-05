/**
 * Comment-aware scanners for protobuf mapping rewrite (aligned with
 * `skipProtobufMappingWs` / transport `skipWs`).
 */

/** True when `index` sits on a `# …` comment line. */
export function isInsideHashComment(source: string, index: number): boolean {
  for (let i = index - 1; i >= 0; i--) {
    const c = source[i];
    if (c === '\n') return false;
    if (c === '#') return true;
  }
  return false;
}

/** Matching `)` for a `(` at `openParenOffset`, or -1 if unclosed. */
export function findMatchingCloseParen(source: string, openParenOffset: number): number {
  let depth = 0;
  for (let j = openParenOffset; j < source.length; j++) {
    const c = source[j];
    // Parentheses inside `#` comments do not count (same trivia as skipProtobufMappingWs).
    if (c === '#') {
      while (j < source.length && source[j] !== '\n') j++;
      continue;
    }
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) {
        return j;
      }
    }
  }
  return -1;
}

/** True when the next non-whitespace / non-comment token from `start` is `{`. */
export function skipsToOpenBrace(source: string, start: number): boolean {
  let j = start;
  while (j < source.length) {
    if (/\s/.test(source[j]!)) {
      j++;
      continue;
    }
    if (source[j] === '#') {
      while (j < source.length && source[j] !== '\n') j++;
      continue;
    }
    break;
  }
  return source[j] === '{';
}

/** First `message@Name` in `[from, to)` that is not inside a `#` comment. */
export function messageAtNameOutsideComments(
  source: string,
  from: number,
  to: number,
): string | undefined {
  const messageAt = /message@([A-Za-z0-9_]+)/g;
  messageAt.lastIndex = from;
  let match: RegExpExecArray | null;
  while ((match = messageAt.exec(source)) && match.index < to) {
    if (!isInsideHashComment(source, match.index)) {
      return match[1];
    }
  }
  return undefined;
}

/** `message@Name` in the type clause that ends at the `)` of a `): path` bind. */
export function messageAtNameAtBind(source: string, closeParenOffset: number): string | undefined {
  let depth = 0;
  for (let j = closeParenOffset; j >= 0; j--) {
    if (isInsideHashComment(source, j)) {
      continue;
    }
    const c = source[j];
    if (c === ')') depth++;
    else if (c === '(') {
      depth--;
      if (depth === 0) {
        return messageAtNameOutsideComments(source, j + 1, closeParenOffset);
      }
    }
  }
  return undefined;
}

/** `message@Name` in a GraphQL-field-first type clause `name: 1(message@Name)`. */
export function messageAtNameFromOpenParen(
  source: string,
  openParenOffset: number,
): string | undefined {
  const closeParenOffset = findMatchingCloseParen(source, openParenOffset);
  if (closeParenOffset < 0) return undefined;
  return messageAtNameOutsideComments(source, openParenOffset + 1, closeParenOffset);
}
