import {
  isIdentStart,
  readIdent,
  readQuoted,
  skipWs,
  stripInlineHashComments,
} from './binder-scan.js';

export function readSqlPseudoOrPath(
  text: string,
  start: number,
): { kind: 'args' | 'this' | 'fn' | 'pseudo'; raw: string; next: number } {
  if (text[start] !== '$') {
    throw new Error(`expected "$" at index ${start}`);
  }
  if (start + 1 >= text.length || !isIdentStart(text[start + 1]!)) {
    return { kind: 'pseudo', raw: '$', next: start + 1 };
  }
  const head = readIdent(text, start + 1);
  let i = head.next;
  if (head.value === 'args' || head.value === 'this' || head.value === 'fn') {
    const segs: string[] = [];
    while (i < text.length && text[i] === '.') {
      i++;
      const seg = readIdent(text, i);
      segs.push(seg.value);
      i = seg.next;
    }
    return {
      kind: head.value,
      raw: `$${head.value}${segs.length ? '.' + segs.join('.') : ''}`,
      next: i,
    };
  }
  return { kind: 'pseudo', raw: `$${head.value}`, next: i };
}

export function parseSqlBlock(text: string, start: number, expectClosing: boolean): number {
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
      const rhs = readSqlPseudoOrPath(text, afterDots);
      if (rhs.kind !== 'args' && rhs.kind !== 'this') {
        throw new Error(`spread target must be a $args or $this path, got "${rhs.raw}"`);
      }
      i = skipWs(text, rhs.next);
      continue;
    }
    if (text[i] === '$') {
      const pseudo = readSqlPseudoOrPath(text, i);
      i = skipWs(text, pseudo.next);
      continue;
    }
    const key = readIdent(text, i);
    i = skipWs(text, key.next);
    if (i < text.length && text[i] === '{') {
      i = skipWs(text, parseSqlBlock(text, i + 1, true));
      continue;
    }
    if (i >= text.length || text[i] !== ':') {
      continue;
    }
    i = skipWs(text, i + 1);
    if (i < text.length && text[i] === '{') {
      i = skipWs(text, parseSqlBlock(text, i + 1, true));
      continue;
    }
    if (i < text.length && text[i] === '$') {
      const rhs = readSqlPseudoOrPath(text, i);
      i = skipWs(text, rhs.next);
      continue;
    }
    if (i < text.length && (text[i] === '"' || text[i] === "'")) {
      i = skipWs(text, readQuoted(text, i));
      continue;
    }
    const col = readIdent(text, i);
    i = skipWs(text, col.next);
  }
  if (expectClosing) {
    throw new Error('unclosed "{"');
  }
  return i;
}

/** Validate `@sql` `where` / `set` / `selection` / planner binder syntax. */
export function validateSqlMappingSyntax(source: string): string | null {
  if (!source.trim()) return null;
  try {
    const text = stripInlineHashComments(source);
    const next = parseSqlBlock(text, 0, false);
    if (next < text.length && text.slice(next).trim()) {
      return `unexpected trailing content "${text.slice(next, next + 40).trim()}"`;
    }
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/** Validate `@sql(through:)` many-to-many junction block syntax. */
export function validateSqlThroughSyntax(source: string): string | null {
  if (!source.trim()) return null;
  const lines = source
    .split('\n')
    .map(l => {
      const hash = l.indexOf('#');
      return (hash === -1 ? l : l.slice(0, hash)).trim();
    })
    .filter(Boolean);

  const map = new Map<string, string>();
  for (const line of lines) {
    const idx = line.indexOf(':');
    if (idx <= 0) {
      return `expected "key: value" entry, got "${line}"`;
    }
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!key || !value) {
      return `expected non-empty "key: value" entry, got "${line}"`;
    }
    map.set(key, value);
  }

  const requiredKeys = ['table', 'local', 'remote', 'parent', 'target'] as const;
  const missing = requiredKeys.filter(k => !map.get(k));
  if (missing.length > 0) {
    return `missing required keys: ${missing.join(', ')} (expected table, local, remote, parent, target)`;
  }

  const parentRaw = map.get('parent')!;
  if (!parentRaw.startsWith('$this.')) {
    return `parent must be a $this.<field> path, got "${parentRaw}"`;
  }
  const parentErr = validateSqlMappingSyntax(`_: ${parentRaw}`);
  if (parentErr) {
    return `invalid parent path "${parentRaw}": ${parentErr}`;
  }
  return null;
}
