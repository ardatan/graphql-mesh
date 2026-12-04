export const THRIFT_WIRE_TOKENS = new Set([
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

export function findDepth0Comma(s: string): number {
  let depth = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '<') depth++;
    else if (c === '>') depth--;
    else if (c === ',' && depth === 0) return i;
  }
  return -1;
}

export function validateThriftWireType(wire: string): string | null {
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

export function validateThriftPipeSuffixes(rest: string): string | null {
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

export function flattenThriftLines(source: string): string[] {
  const out: string[] = [];
  for (const raw of source.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    out.push(line);
  }
  return out;
}

export function parseThriftArgBlock(
  lines: string[],
  start: number,
  expectClosing: boolean,
): number {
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
export function parseThriftSelectionHead(
  line: string,
): { wire: string | undefined; rest: string } | null {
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

export function parseThriftSelectionBlock(
  lines: string[],
  start: number,
  expectClosing: boolean,
): number {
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
