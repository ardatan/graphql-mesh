import { skipQuotedStringEnd } from './refsQuotes.js';

/** Peel one balanced outer `{ … }` wrapper when it spans the whole selection. */
function peelOuterJsonSelectionObject(selection: string): string {
  const body = selection.trim();
  if (!body.startsWith('{') || !body.endsWith('}')) {
    return body;
  }
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '"' || c === "'") {
      i = skipQuotedStringEnd(body, i) - 1;
      continue;
    }
    if (c === '{') {
      depth++;
    } else if (c === '}') {
      depth--;
      if (depth === 0 && i !== body.length - 1) {
        return body;
      }
    }
  }
  return depth === 0 ? body.slice(1, -1).trim() : body;
}

/** Top-level argument names in a JSONSelection object (ignores nested object keys). */
export function topLevelJsonSelectionArgNames(selection: string | undefined): string[] {
  if (!selection?.trim()) {
    return [];
  }
  const names: string[] = [];
  // `{ unknown: $this.id }` must yield `unknown` (composition validates source args).
  const body = peelOuterJsonSelectionObject(selection);
  let depth = 0;
  let i = 0;
  while (i < body.length) {
    const c = body[i]!;
    if (c === '"' || c === "'") {
      i = skipQuotedStringEnd(body, i);
      continue;
    }
    if (c === '{') {
      depth++;
      i++;
      continue;
    }
    if (c === '}') {
      depth = Math.max(0, depth - 1);
      i++;
      continue;
    }
    if (depth === 0) {
      const rest = body.slice(i);
      const m = /^([_A-Za-z][_0-9A-Za-z]*)\s*:/.exec(rest);
      if (m && (i === 0 || /[\s\r\n]/.test(body[i - 1]!))) {
        names.push(m[1]!);
        i += m[0].length;
        continue;
      }
    }
    i++;
  }
  return [...new Set(names)];
}
