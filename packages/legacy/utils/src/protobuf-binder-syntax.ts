export const PROTO_SCALARS = new Set([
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

export function skipProtoWs(source: string, start: number): number {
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

export function protoSnippet(source: string, i: number): string {
  return JSON.stringify(source.slice(i, i + 24));
}

export type ProtoRefCheck =
  { kind: 'named'; name: string } | { kind: 'ancestor'; levelsUp: number; depth: number };

export function parseProtoType(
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

export function parseProtoFieldList(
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
