import { findDepth0Comma } from './binder-scan.js';

/** Split `s` on `sep` at bracket/paren depth 0, ignoring separators inside quoted strings. */
function splitTopLevel(s: string, sep: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: '"' | "'" | null = null;
  let start = 0;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (quote) {
      if (c === '\\') {
        i++;
        continue;
      }
      if (c === quote) quote = null;
      continue;
    }
    if (c === '"' || c === "'") {
      quote = c;
      continue;
    }
    if (c === '(' || c === '[') depth++;
    else if (c === ')' || c === ']') depth--;
    else if (c === sep && depth === 0) {
      out.push(s.slice(start, i));
      start = i + 1;
    }
  }
  out.push(s.slice(start));
  return out;
}

function readParenCall(src: string, head: string): { args: string; rest: string } | null {
  if (!src.startsWith(`${head}(`)) return null;
  let depth = 0;
  for (let i = head.length; i < src.length; i++) {
    const c = src[i];
    if (c === '(') depth++;
    else if (c === ')') {
      depth--;
      if (depth === 0) {
        return { args: src.slice(head.length + 1, i), rest: src.slice(i + 1) };
      }
    }
  }
  return null;
}

/** Each `->match(...)` arm must be `[from, to]` with non-empty values. */
function validateMatchArms(inner: string): string | null {
  for (const part of splitTopLevel(inner, ',')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) {
      return `malformed ->match arm "${trimmed}" (expected [from, to])`;
    }
    const body = trimmed.slice(1, -1);
    const comma = findDepth0Comma(body);
    if (comma < 0) {
      return `malformed ->match arm "${trimmed}" (expected [from, to])`;
    }
    if (!body.slice(0, comma).trim() || !body.slice(comma + 1).trim()) {
      return `malformed ->match arm "${trimmed}" (empty value)`;
    }
  }
  return null;
}

/** Validate trailing Connectors-style pipes: `->get("k")`, `->match(...)`, `->map(@->match(...))`. */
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
    if (cursor.startsWith('->match(')) {
      const call = readParenCall(cursor, '->match');
      if (!call) {
        return `unclosed pipe expression "${cursor}"`;
      }
      const err = validateMatchArms(call.args);
      if (err) return err;
      cursor = call.rest.trim();
      continue;
    }
    if (cursor.startsWith('->map(')) {
      const call = readParenCall(cursor, '->map');
      if (!call) {
        return `unclosed pipe expression "${cursor}"`;
      }
      const inner = call.args.trim();
      const matchCall = inner.startsWith('@')
        ? readParenCall(inner.slice(1).trim(), '->match')
        : null;
      if (!matchCall || matchCall.rest.trim()) {
        return `unsupported ->map(...) argument "${inner}" (expected @->match(...))`;
      }
      const err = validateMatchArms(matchCall.args);
      if (err) return err;
      cursor = call.rest.trim();
      continue;
    }
    return `unsupported Thrift pipe "${cursor}"`;
  }
  return null;
}
