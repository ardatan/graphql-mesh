import { findBalancedParenClose } from '../selection.js';

/**
 * Output field paths a Connectors `selection` produces (aliases and nesting).
 * `id: product_id` → `id`; `product_id: id` → `product_id`; `store { id }` → `store.id`.
 * Dotted sources after an alias (`product_id: data.id`) do not invent an `id` output.
 * Root JSON paths (`$.data { id }`) unwrap the response only; outputs stay `id`.
 */
export function connectSelectionOutputPaths(selection: string | undefined): string[] {
  if (!selection?.trim()) {
    return [];
  }
  return collectOutputLeafPaths(selection, []).map(parts => parts.join('.'));
}

/** True when `selection` exposes `keyPath` as a selected output path (exact match). */
export function selectionIncludesOutputPath(
  selection: string | undefined,
  keyPath: string,
): boolean {
  if (!keyPath) {
    return false;
  }
  const outputs = connectSelectionOutputPaths(selection);
  return outputs.includes(keyPath);
}

function collectOutputLeafPaths(body: string, prefix: string[]): string[][] {
  const paths: string[][] = [];
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /\s/.test(body[i]!)) {
      i++;
    }
    if (i >= body.length) {
      break;
    }
    // Line comments in community fixtures (`# https://...`).
    if (body[i] === '#') {
      while (i < body.length && body[i] !== '\n') {
        i++;
      }
      continue;
    }
    // `$.data { id name }` / `$ { id }`: response path, not an output prefix.
    if (body[i] === '$') {
      i = consumeSelectionSourceExpr(body, i);
      while (i < body.length && /\s/.test(body[i]!)) {
        i++;
      }
      if (body[i] === '{') {
        i++;
        let depth = 1;
        const innerStart = i;
        while (i < body.length && depth > 0) {
          if (body[i] === '{') depth++;
          else if (body[i] === '}') depth--;
          i++;
        }
        paths.push(
          ...collectOutputLeafPaths(body.slice(innerStart, Math.max(innerStart, i - 1)), prefix),
        );
      }
      continue;
    }
    const nameMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
    if (!nameMatch) {
      i++;
      continue;
    }
    const name = nameMatch[1]!;
    i += name.length;
    while (i < body.length && /\s/.test(body[i]!)) {
      i++;
    }
    const outputName = name;
    if (body[i] === ':') {
      // `alias: source` — output name is the alias; consume the full source expr.
      i++;
      while (i < body.length && /\s/.test(body[i]!)) {
        i++;
      }
      i = consumeSelectionSourceExpr(body, i);
      while (i < body.length && /\s/.test(body[i]!)) {
        i++;
      }
    }
    if (body[i] === '{') {
      i++;
      let depth = 1;
      const innerStart = i;
      while (i < body.length && depth > 0) {
        if (body[i] === '{') {
          depth++;
        } else if (body[i] === '}') {
          depth--;
        }
        i++;
      }
      paths.push(
        ...collectOutputLeafPaths(body.slice(innerStart, Math.max(innerStart, i - 1)), [
          ...prefix,
          outputName,
        ]),
      );
    } else {
      paths.push([...prefix, outputName]);
    }
  }
  return paths;
}

/**
 * Skip source expressions after an alias colon: `data.id`, `$status`, `$["id"]`,
 * `$->get("x")`, and bracket / method chains. Bracket contents are not outputs.
 */
function consumeSelectionSourceExpr(body: string, start: number): number {
  let i = start;
  if (i >= body.length) {
    return i;
  }
  if (body[i] === '$') {
    i++;
    while (i < body.length && /[A-Za-z0-9_]/.test(body[i]!)) {
      i++;
    }
    // `$("x{y")` — consume balanced `$()` before `{` is mistaken for selection.
    if (body[i] === '(') {
      const close = findBalancedParenClose(body, i);
      i = close === -1 ? body.length : close + 1;
    }
  } else if (body[i] === '"' || body[i] === "'") {
    i = consumeQuoted(body, i);
  } else {
    const ident = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
    if (!ident) {
      // Bare bracket source: `["id"]` (rare); still consume so `id` is not an output.
      if (body[i] !== '[') {
        return i;
      }
    } else {
      i += ident[1]!.length;
    }
  }
  while (i < body.length) {
    if (body[i] === '[') {
      i = consumeBracket(body, i);
      continue;
    }
    if (body[i] === '.') {
      i++;
      const next = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
      if (!next) {
        if (body[i] === '[') {
          continue;
        }
        break;
      }
      i += next[1]!.length;
      continue;
    }
    if (body[i] === '-' && body[i + 1] === '>') {
      // method chain: skip until whitespace / `{` / end (best-effort)
      i += 2;
      while (i < body.length && !/\s/.test(body[i]!) && body[i] !== '{') {
        if (body[i] === '(') {
          // Quote-aware: `get("(")` must not treat the string `(` as a nested paren.
          const close = findBalancedParenClose(body, i);
          i = close === -1 ? body.length : close + 1;
          continue;
        }
        if (body[i] === '"' || body[i] === "'") {
          i = consumeQuoted(body, i);
          continue;
        }
        if (body[i] === '[') {
          i = consumeBracket(body, i);
          continue;
        }
        i++;
      }
      continue;
    }
    break;
  }
  return i;
}

function consumeQuoted(body: string, start: number): number {
  const quote = body[start]!;
  let i = start + 1;
  while (i < body.length) {
    if (body[i] === '\\') {
      i += 2;
      continue;
    }
    if (body[i] === quote) {
      return i + 1;
    }
    i++;
  }
  return i;
}

function consumeBracket(body: string, start: number): number {
  let i = start + 1;
  let depth = 1;
  while (i < body.length && depth > 0) {
    if (body[i] === '"' || body[i] === "'") {
      i = consumeQuoted(body, i);
      continue;
    }
    if (body[i] === '[') depth++;
    else if (body[i] === ']') depth--;
    i++;
  }
  return i;
}
