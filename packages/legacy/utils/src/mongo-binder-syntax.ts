import {
  isIdentStart,
  readDottedIdent,
  readIdent,
  readNumberLiteral,
  readQuoted,
  skipWs,
  stripInlineHashComments,
} from './binder-scan.js';

export function readMongoPseudoOrPath(
  text: string,
  start: number,
): { kind: 'args' | 'this' | 'pseudo'; raw: string; next: number } {
  if (text[start] !== '$') {
    throw new Error(`expected "$" at index ${start}`);
  }
  if (start + 1 >= text.length || !isIdentStart(text[start + 1]!)) {
    return { kind: 'pseudo', raw: '$', next: start + 1 };
  }
  const path = readDottedIdent(text, start + 1);
  const head = path.value.split('.')[0];
  const kind = head === 'args' ? 'args' : head === 'this' ? 'this' : 'pseudo';
  return { kind, raw: `$${path.value}`, next: path.next };
}

export function parseMongoBlock(text: string, start: number, expectClosing: boolean): number {
  let i = skipWs(text, start);
  while (i < text.length) {
    if (text[i] === '}') {
      if (!expectClosing) {
        throw new Error(`unexpected "}" at index ${i}`);
      }
      return i + 1;
    }
    if (!expectClosing && text[i] === '{') {
      throw new Error(`unexpected "{" at index ${i}`);
    }
    if (text.startsWith('...', i)) {
      const afterDots = skipWs(text, i + 3);
      if (afterDots >= text.length || text[afterDots] !== '$') {
        throw new Error(`expected "$" after "..." at index ${i}`);
      }
      const rhs = readMongoPseudoOrPath(text, afterDots);
      if (rhs.kind !== 'args' && rhs.kind !== 'this') {
        throw new Error(`spread target must be a $args or $this path, got "${rhs.raw}"`);
      }
      i = skipWs(text, rhs.next);
      continue;
    }
    if (text[i] === '$') {
      if (i + 1 >= text.length || !isIdentStart(text[i + 1]!)) {
        const pseudo = readMongoPseudoOrPath(text, i);
        i = skipWs(text, pseudo.next);
        continue;
      }
      const stageKey = readDottedIdent(text, i + 1);
      let j = skipWs(text, stageKey.next);
      if (j < text.length && text[j] === ':') {
        j = skipWs(text, j + 1);
        if (j < text.length && text[j] === '{') {
          i = skipWs(text, parseMongoBlock(text, j + 1, true));
          continue;
        }
        if (j < text.length && text[j] === '$') {
          const rhs = readMongoPseudoOrPath(text, j);
          i = skipWs(text, rhs.next);
          continue;
        }
        if (j < text.length && (text[j] === '"' || text[j] === "'")) {
          i = skipWs(text, readQuoted(text, j));
          continue;
        }
        if (j < text.length && (text[j] === '-' || (text[j]! >= '0' && text[j]! <= '9'))) {
          const numNext = readNumberLiteral(text, j);
          if (numNext != null) {
            i = skipWs(text, numNext);
            continue;
          }
        }
        const col = readDottedIdent(text, j);
        i = skipWs(text, col.next);
        continue;
      }
      const pseudo = readMongoPseudoOrPath(text, i);
      i = skipWs(text, pseudo.next);
      continue;
    }

    const key = readIdent(text, i);
    i = skipWs(text, key.next);
    if (i < text.length && text[i] === '{') {
      i = skipWs(text, parseMongoBlock(text, i + 1, true));
      continue;
    }
    if (i >= text.length || text[i] !== ':') {
      continue;
    }
    i = skipWs(text, i + 1);
    if (i < text.length && text[i] === '{') {
      i = skipWs(text, parseMongoBlock(text, i + 1, true));
      continue;
    }
    if (i < text.length && text[i] === '$') {
      const rhs = readMongoPseudoOrPath(text, i);
      const j = skipWs(text, rhs.next);
      if (j < text.length && text[j] === '{') {
        i = skipWs(text, parseMongoBlock(text, j + 1, true));
        continue;
      }
      i = j;
      continue;
    }
    if (i < text.length && (text[i] === '"' || text[i] === "'")) {
      i = skipWs(text, readQuoted(text, i));
      continue;
    }
    if (i < text.length && (text[i] === '-' || (text[i]! >= '0' && text[i]! <= '9'))) {
      const numNext = readNumberLiteral(text, i);
      if (numNext != null) {
        i = skipWs(text, numNext);
        continue;
      }
    }
    const col = readDottedIdent(text, i);
    i = skipWs(text, col.next);
  }
  if (expectClosing) {
    throw new Error('unclosed "{"');
  }
  return i;
}

/** Validate `@mongo__*` `query` / `set` / `selection` binder syntax. */
export function validateMongoMappingSyntax(source: string): string | null {
  if (!source.trim()) return null;
  try {
    const text = stripInlineHashComments(source, true);
    const next = parseMongoBlock(text, 0, false);
    if (next < text.length && text.slice(next).trim()) {
      return `unexpected trailing content "${text.slice(next, next + 40).trim()}"`;
    }
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}
