/**
 * Lightweight, zero-dependency syntax validators for Mesh protocol binder strings
 * (`@sql`, `@mongo__*`, `@thrift__rpc`, `@protobuf__rpc`).
 *
 * Each validator returns `null` when valid or a concise diagnostic string describing
 * the syntax error so callers can attach the directive name, argument, and coordinate.
 */

const PROTO_SCALARS = new Set([
  'bool',
  'int32',
  'sint32',
  'uint32',
  'int64',
  'sint64',
  'uint64',
  'fixed32',
  'fixed64',
  'sfixed32',
  'sfixed64',
  'float',
  'double',
  'string',
  'bytes',
]);

const THRIFT_WIRE_TOKENS = new Set([
  'bool',
  'byte',
  'i8',
  'i16',
  'i32',
  'i64',
  'double',
  'string',
  'struct',
  'list',
  'set',
  'map',
  'void',
]);

function stripInlineHashComments(source: string): string {
  return source
    .split('\n')
    .map(line => {
      const idx = line.indexOf('#');
      if (idx === -1) return line;
      let inQuote: '"' | "'" | null = null;
      for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (inQuote) {
          if (c === '\\') {
            i++;
            continue;
          }
          if (c === inQuote) inQuote = null;
          continue;
        }
        if (c === '"' || c === "'") {
          inQuote = c;
          continue;
        }
        if (c === '#') {
          return line.slice(0, i);
        }
      }
      return line;
    })
    .join('\n');
}

function skipWs(text: string, start: number): number {
  let i = start;
  while (i < text.length && /\s/.test(text[i]!)) i++;
  return i;
}

function isIdentStart(c: string): boolean {
  return /[A-Za-z_]/.test(c);
}

function isIdentCont(c: string): boolean {
  return /[A-Za-z0-9_]/.test(c);
}

function readIdent(text: string, start: number): { value: string; next: number } {
  const i0 = skipWs(text, start);
  if (i0 >= text.length || !isIdentStart(text[i0]!)) {
    throw new Error(`expected identifier at index ${i0} near "${text.slice(i0, i0 + 20)}"`);
  }
  let i = i0 + 1;
  while (i < text.length && isIdentCont(text[i]!)) i++;
  return { value: text.slice(i0, i), next: i };
}

function readDottedIdent(text: string, start: number): { value: string; next: number } {
  const first = readIdent(text, start);
  let value = first.value;
  let i = first.next;
  while (i < text.length && text[i] === '.') {
    i++;
    const next = readIdent(text, i);
    value += `.${next.value}`;
    i = next.next;
  }
  return { value, next: i };
}

function readQuoted(text: string, start: number): number {
  const q = text[start];
  let i = start + 1;
  while (i < text.length) {
    const c = text[i];
    if (c === '\\' && i + 1 < text.length) {
      i += 2;
      continue;
    }
    if (c === q) {
      return i + 1;
    }
    i++;
  }
  throw new Error('unclosed string literal');
}

function readNumberLiteral(text: string, start: number): number | null {
  let i = start;
  if (text[i] === '-') i++;
  if (i >= text.length || text[i]! < '0' || text[i]! > '9') return null;
  while (i < text.length && text[i]! >= '0' && text[i]! <= '9') i++;
  if (i < text.length && text[i] === '.') {
    i++;
    if (i >= text.length || text[i]! < '0' || text[i]! > '9') return null;
    while (i < text.length && text[i]! >= '0' && text[i]! <= '9') i++;
  }
  if (i < text.length && (text[i] === 'e' || text[i] === 'E')) {
    i++;
    if (i < text.length && (text[i] === '+' || text[i] === '-')) i++;
    if (i >= text.length || text[i]! < '0' || text[i]! > '9') return null;
    while (i < text.length && text[i]! >= '0' && text[i]! <= '9') i++;
  }
  return i;
}

function readSqlPseudoOrPath(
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

function parseSqlBlock(text: string, start: number, expectClosing: boolean): number {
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

function readMongoPseudoOrPath(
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

function parseMongoBlock(text: string, start: number, expectClosing: boolean): number {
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
    const text = stripInlineHashComments(source);
    const next = parseMongoBlock(text, 0, false);
    if (next < text.length && text.slice(next).trim()) {
      return `unexpected trailing content "${text.slice(next, next + 40).trim()}"`;
    }
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

function findDepth0Comma(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '<') depth++;
    else if (c === '>') depth--;
    else if (c === ',' && depth === 0) return i;
  }
  return -1;
}

function validateThriftWireType(wire: string): string | null {
  const trimmed = wire.trim();
  if (!trimmed) {
    return 'empty Thrift wire type';
  }
  const list = trimmed.match(/^list(?:<(.+)>)?$/);
  if (list) {
    return list[1] != null ? validateThriftWireType(list[1]) : null;
  }
  const set = trimmed.match(/^set(?:<(.+)>)?$/);
  if (set) {
    return set[1] != null ? validateThriftWireType(set[1]) : null;
  }
  const map = trimmed.match(/^map<(.+)>$/);
  if (map) {
    const comma = findDepth0Comma(map[1]!);
    if (comma < 0) {
      return `malformed map wire type "${trimmed}" (expected map<keyType, valType>)`;
    }
    const keyErr = validateThriftWireType(map[1]!.slice(0, comma));
    if (keyErr) return keyErr;
    return validateThriftWireType(map[1]!.slice(comma + 1));
  }
  if (THRIFT_WIRE_TOKENS.has(trimmed)) {
    return null;
  }
  return `unknown Thrift wire type "${trimmed}"`;
}

function validateThriftPipeSuffixes(rest: string): string | null {
  let cursor = rest.trim();
  while (cursor.length > 0) {
    if (!cursor.startsWith('->')) {
      return `unexpected trailing token "${cursor}"`;
    }
    if (cursor.startsWith('->get("')) {
      const end = cursor.indexOf('")', 7);
      if (end < 0) {
        return `unclosed ->get("...") pipe in "${cursor}"`;
      }
      cursor = cursor.slice(end + 2).trim();
      continue;
    }
    if (cursor.startsWith('->match(') || cursor.startsWith('->map(')) {
      const headLen = cursor.startsWith('->match(') ? '->match'.length : '->map'.length;
      let depth = 0;
      let closedAt = -1;
      for (let i = headLen; i < cursor.length; i++) {
        const c = cursor[i];
        if (c === '(') depth++;
        else if (c === ')') {
          depth--;
          if (depth === 0) {
            closedAt = i;
            break;
          }
        }
      }
      if (closedAt < 0) {
        return `unclosed pipe expression "${cursor}"`;
      }
      cursor = cursor.slice(closedAt + 1).trim();
      continue;
    }
    return `unsupported Thrift pipe "${cursor}"`;
  }
  return null;
}

function flattenThriftLines(source: string): string[] {
  const out: string[] = [];
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    out.push(line);
  }
  return out;
}

function parseThriftArgBlock(lines: string[], start: number, expectClosing: boolean): number {
  let i = start;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line === '}') {
      if (!expectClosing) {
        throw new Error('unexpected "}"');
      }
      return i + 1;
    }
    const m = line.match(/^(-?\d+)\(([^)]+)\):(.*)$/);
    if (!m) {
      throw new Error(`invalid Thrift args line "${line}"`);
    }
    const wireErr = validateThriftWireType(m[2]!);
    if (wireErr) {
      throw new Error(`${wireErr} in "${line}"`);
    }
    let valuePath = m[3]!.trim();
    if (!valuePath) {
      throw new Error(`missing value path in "${line}"`);
    }
    const opensBlock = line.trimEnd().endsWith('{') || valuePath.endsWith('{');
    if (valuePath.endsWith('{')) {
      valuePath = valuePath.slice(0, -1).trim();
    }
    const arrow = valuePath.indexOf('->');
    if (arrow >= 0) {
      const pipeErr = validateThriftPipeSuffixes(valuePath.slice(arrow));
      if (pipeErr) {
        throw new Error(`${pipeErr} in "${line}"`);
      }
    }
    i++;
    if (opensBlock) {
      i = parseThriftArgBlock(lines, i, true);
    }
  }
  if (expectClosing) {
    throw new Error('unclosed "{"');
  }
  return i;
}

/** Linear-time split of `name: <id>(<wire>)? <rest>` (avoids backtracking-prone regex). */
function parseThriftSelectionHead(line: string): { wire: string | undefined; rest: string } | null {
  const colon = line.indexOf(':');
  if (colon <= 0) return null;
  const graphqlName = line.slice(0, colon).trim();
  if (!/^[A-Za-z_]\w*$/.test(graphqlName)) return null;
  const afterColon = line.slice(colon + 1).trimStart();
  const idMatch = /^-?\d+/.exec(afterColon);
  if (!idMatch) return null;
  let cursor = afterColon.slice(idMatch[0].length);
  let wire: string | undefined;
  if (cursor.startsWith('(')) {
    const close = cursor.indexOf(')');
    if (close < 0) return null;
    wire = cursor.slice(1, close).trim();
    if (!wire) return null;
    cursor = cursor.slice(close + 1);
  }
  return { wire, rest: cursor.trim() };
}

function parseThriftSelectionBlock(lines: string[], start: number, expectClosing: boolean): number {
  let i = start;
  while (i < lines.length) {
    const line = lines[i]!;
    if (line === '}') {
      if (!expectClosing) {
        throw new Error('unexpected "}"');
      }
      return i + 1;
    }
    const head = parseThriftSelectionHead(line);
    if (!head) {
      throw new Error(`invalid Thrift selection line "${line}"`);
    }
    if (head.wire != null) {
      const wireErr = validateThriftWireType(head.wire);
      if (wireErr) {
        throw new Error(`${wireErr} in "${line}"`);
      }
    }
    let rest = head.rest;
    const opensBlock = rest.endsWith('{');
    if (opensBlock) {
      rest = rest.slice(0, -1).trim();
    }
    if (rest) {
      const pipeErr = validateThriftPipeSuffixes(rest);
      if (pipeErr) {
        throw new Error(`${pipeErr} in "${line}"`);
      }
    }
    i++;
    if (opensBlock) {
      i = parseThriftSelectionBlock(lines, i, true);
    }
  }
  if (expectClosing) {
    throw new Error('unclosed "{"');
  }
  return i;
}

/** Validate `@thrift__rpc(args:)` compact mapping syntax. */
export function validateThriftCompactArgsSyntax(source: string): string | null {
  const lines = flattenThriftLines(source);
  if (!lines.length) return null;
  try {
    parseThriftArgBlock(lines, 0, false);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/** Validate `@thrift__rpc(selection:)` compact mapping syntax. */
export function validateThriftCompactSelectionSyntax(source: string): string | null {
  const lines = flattenThriftLines(source);
  if (!lines.length) return null;
  if (lines.length === 1 && lines[0]!.startsWith('$(')) {
    const line = lines[0]!;
    const close = line.indexOf(')');
    if (close <= 2) {
      return `invalid scalar Thrift selection "${line}" (expected $(<wireType>))`;
    }
    const wireErr = validateThriftWireType(line.slice(2, close));
    if (wireErr) return wireErr;
    const pipeErr = validateThriftPipeSuffixes(line.slice(close + 1));
    if (pipeErr) return pipeErr;
    return null;
  }
  try {
    parseThriftSelectionBlock(lines, 0, false);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

/** Validate `@thrift__rpc(throws:)` compact mapping syntax. */
export function validateThriftCompactThrowsSyntax(source: string): string | null {
  const lines = flattenThriftLines(source);
  if (!lines.length) return null;
  try {
    parseThriftSelectionBlock(lines, 0, false);
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}

function skipProtoWs(source: string, start: number): number {
  let i = start;
  while (i < source.length) {
    if (/\s/.test(source[i]!)) {
      i++;
      continue;
    }
    if (source[i] === '#') {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    break;
  }
  return i;
}

function protoSnippet(source: string, i: number): string {
  return JSON.stringify(source.slice(i, i + 24));
}

type ProtoRefCheck =
  { kind: 'named'; name: string } | { kind: 'ancestor'; levelsUp: number; depth: number };

function parseProtoType(
  source: string,
  start: number,
  depth: number,
  refs: ProtoRefCheck[],
): number {
  let i = skipProtoWs(source, start);
  if (source.startsWith('repeated', i) && !/[A-Za-z0-9_]/.test(source[i + 8] || '')) {
    return parseProtoType(source, i + 8, depth, refs);
  }
  if (source.startsWith('map<', i)) {
    i = parseProtoType(source, i + 4, depth, refs);
    i = skipProtoWs(source, i);
    if (source[i] !== ',') {
      throw new Error(`expected "," in map<> at ${protoSnippet(source, i)}`);
    }
    i = parseProtoType(source, i + 1, depth, refs);
    i = skipProtoWs(source, i);
    if (source[i] !== '>') {
      throw new Error(`expected ">" in map<> at ${protoSnippet(source, i)}`);
    }
    return i + 1;
  }
  if (source.startsWith('enum{', i) || source.startsWith('enum {', i)) {
    const brace = source.indexOf('{', i);
    i = skipProtoWs(source, brace + 1);
    while (i < source.length && source[i] !== '}') {
      const nameStart = i;
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i]!)) i++;
      if (i === nameStart) {
        throw new Error(`expected enum value name at ${protoSnippet(source, i)}`);
      }
      i = skipProtoWs(source, i);
      if (source[i] !== '=') {
        throw new Error(`expected "=" in enum at ${protoSnippet(source, i)}`);
      }
      i = skipProtoWs(source, i + 1);
      const numStart = i;
      if (source[i] === '-') i++;
      while (i < source.length && /[0-9]/.test(source[i]!)) i++;
      if (i === numStart || (i === numStart + 1 && source[numStart] === '-')) {
        throw new Error(`expected integer enum value at ${protoSnippet(source, numStart)}`);
      }
      i = skipProtoWs(source, i);
      if (source[i] === ',') {
        i = skipProtoWs(source, i + 1);
      }
    }
    if (source[i] !== '}') {
      throw new Error(`expected "}" in enum at ${protoSnippet(source, i)}`);
    }
    return i + 1;
  }
  if (source.startsWith('message', i) && !/[A-Za-z0-9_]/.test(source[i + 7] || '')) {
    let j = i + 7;
    if (source[j] === '&') {
      j++;
      let levelsUp = 0;
      if (j < source.length && /[0-9]/.test(source[j]!)) {
        const numStart = j;
        while (j < source.length && /[0-9]/.test(source[j]!)) j++;
        levelsUp = Number(source.slice(numStart, j));
      }
      refs.push({ kind: 'ancestor', levelsUp, depth });
      return j;
    }
    if (source[j] === '@') {
      j++;
      const nameStart = j;
      while (j < source.length && /[A-Za-z0-9_]/.test(source[j]!)) j++;
      const name = source.slice(nameStart, j);
      if (!name) {
        throw new Error(`expected name after "message@" at ${protoSnippet(source, j)}`);
      }
      refs.push({ kind: 'named', name });
      return j;
    }
    return j;
  }
  const nameStart = i;
  while (i < source.length && /[a-z0-9]/.test(source[i]!)) i++;
  const scalar = source.slice(nameStart, i);
  if (!PROTO_SCALARS.has(scalar)) {
    throw new Error(`unknown protobuf type "${scalar || source.slice(nameStart, nameStart + 12)}"`);
  }
  return i;
}

function parseProtoFieldList(
  source: string,
  start: number,
  depth: number,
  refs: ProtoRefCheck[],
): number {
  let i = skipProtoWs(source, start);
  while (i < source.length && source[i] !== '}') {
    const idStart = i;
    while (i < source.length && /[0-9]/.test(source[i]!)) i++;
    if (i === idStart) {
      throw new Error(`expected field id at ${protoSnippet(source, i)}`);
    }
    const id = Number(source.slice(idStart, i));
    i = skipProtoWs(source, i);
    if (source[i] !== '(') {
      throw new Error(`expected "(" after field id ${id} at ${protoSnippet(source, i)}`);
    }
    i = skipProtoWs(source, i + 1);
    if (source.startsWith('optional', i) && !/[A-Za-z0-9_]/.test(source[i + 8] || '')) {
      i = skipProtoWs(source, i + 8);
    }
    i = parseProtoType(source, i, depth, refs);
    i = skipProtoWs(source, i);
    if (source[i] !== ')') {
      throw new Error(`expected ")" after type at ${protoSnippet(source, i)}`);
    }
    i = skipProtoWs(source, i + 1);
    if (source[i] !== ':') {
      throw new Error(`expected ":" after type at ${protoSnippet(source, i)}`);
    }
    i = skipProtoWs(source, i + 1);
    if (source[i] === '{') {
      i = parseProtoFieldList(source, i + 1, depth + 1, refs);
      i = skipProtoWs(source, i);
      if (source[i] !== '}') {
        throw new Error(`expected "}" at ${protoSnippet(source, i)}`);
      }
      i = skipProtoWs(source, i + 1);
      continue;
    }
    const bindStart = i;
    while (i < source.length && !/[\s{}]/.test(source[i]!)) {
      i++;
    }
    const afterBind = skipProtoWs(source, i);
    if (source[afterBind] === '{') {
      i = parseProtoFieldList(source, afterBind + 1, depth + 1, refs);
      i = skipProtoWs(source, i);
      if (source[i] !== '}') {
        throw new Error(`expected "}" at ${protoSnippet(source, i)}`);
      }
      i = skipProtoWs(source, i + 1);
      continue;
    }
    if (i === bindStart) {
      throw new Error(`expected bind path or "{" after ":" at ${protoSnippet(source, bindStart)}`);
    }
    i = afterBind;
  }
  return i;
}

/** Validate `@protobuf__rpc` `args` / `selection` compact mapping syntax. */
export function validateProtobufCompactMappingSyntax(source: string): string | null {
  if (!source.trim()) return null;
  try {
    const defs = new Set<string>();
    const refs: ProtoRefCheck[] = [];
    let i = skipProtoWs(source, 0);
    while (source[i] === '@') {
      i++;
      const nameStart = i;
      while (i < source.length && /[A-Za-z0-9_]/.test(source[i]!)) i++;
      const name = source.slice(nameStart, i);
      if (!name) {
        throw new Error(`expected name after "@" at ${protoSnippet(source, i)}`);
      }
      i = skipProtoWs(source, i);
      if (source[i] !== '{') {
        throw new Error(`expected "{" after @${name} at ${protoSnippet(source, i)}`);
      }
      // Named def bodies are parsed at depth 1 (enclosing message = 0 levels up).
      i = parseProtoFieldList(source, i + 1, 1, refs);
      i = skipProtoWs(source, i);
      if (source[i] !== '}') {
        throw new Error(`expected "}" after @${name} at ${protoSnippet(source, i)}`);
      }
      defs.add(name);
      i = skipProtoWs(source, i + 1);
    }
    const end = parseProtoFieldList(source, i, 1, refs);
    const tail = skipProtoWs(source, end);
    if (tail < source.length) {
      throw new Error(`unexpected trailing token at ${protoSnippet(source, tail)}`);
    }
    for (const ref of refs) {
      if (ref.kind === 'named' && !defs.has(ref.name)) {
        throw new Error(`unknown message@${ref.name}: no matching @${ref.name} { ... } definition`);
      }
      if (ref.kind === 'ancestor' && ref.levelsUp >= ref.depth) {
        throw new Error(
          `invalid message&${ref.levelsUp === 0 ? '' : ref.levelsUp}: exceeds nesting depth ${ref.depth}`,
        );
      }
    }
    return null;
  } catch (err) {
    return (err as Error).message;
  }
}
