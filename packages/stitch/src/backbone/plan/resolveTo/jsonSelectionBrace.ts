import { blankQuotedRegions, skipJsonQuotedString } from './jsonSelectionQuote.js';

export type VarBraceSelection = {
  varName: '$this' | '$batch';
  /** Dotted segments between the var and `{` (`$this.author` → `['author']`). */
  prefix: string[];
  body: string;
};

/**
 * `$this` / `$batch` occurrences followed by an optional dotted path and a
 * `{ … }` sub-selection (quote-masked scan).
 */
export function collectVarBraceSelections(selection: string): VarBraceSelection[] {
  const unquoted = blankQuotedRegions(selection);
  const hits: VarBraceSelection[] = [];
  let i = 0;
  while (i < unquoted.length) {
    let varName: '$this' | '$batch' | null = null;
    let nsLen = 0;
    if (unquoted.startsWith('$this', i)) {
      nsLen = 5;
      const boundary = unquoted[i + nsLen];
      if (boundary == null || !/[A-Za-z0-9_$]/.test(boundary)) {
        varName = '$this';
      }
    } else if (unquoted.startsWith('$batch', i)) {
      nsLen = 6;
      const boundary = unquoted[i + nsLen];
      if (boundary == null || !/[A-Za-z0-9_$]/.test(boundary)) {
        varName = '$batch';
      }
    }
    if (!varName) {
      i++;
      continue;
    }
    let j = i + nsLen;
    while (j < unquoted.length && /\s/.test(unquoted[j]!)) {
      j++;
    }
    const prefix: string[] = [];
    while (unquoted[j] === '.') {
      j++;
      const m = /^([A-Za-z_][\w]*)/.exec(unquoted.slice(j));
      if (!m) {
        break;
      }
      prefix.push(m[1]!);
      j += m[1]!.length;
      while (j < unquoted.length && /\s/.test(unquoted[j]!)) {
        j++;
      }
    }
    if (unquoted[j] !== '{') {
      i = Math.max(j, i + 1);
      continue;
    }
    j++;
    let depth = 1;
    const bodyStart = j;
    while (j < unquoted.length && depth > 0) {
      const ch = unquoted[j]!;
      if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
      }
      j++;
    }
    if (depth === 0) {
      hits.push({
        varName,
        prefix,
        body: unquoted.slice(bodyStart, j - 1),
      });
    }
    i = j;
  }
  return hits;
}

/**
 * Advance past one JSONSelection RHS expression (path, `$…`, optional `->` methods).
 * Stops before an optional `{…}` body or the next sibling mapping so flat entries
 * like `id: key` do not swallow `profile: account { … }`.
 */
export function consumeJsonSelectionRhsExpr(body: string, start: number): number {
  let i = skipJsonSelectionWs(body, start);
  if (i >= body.length || body[i] === '{') {
    return i;
  }
  if (body[i] !== '$' && !/[A-Za-z_]/.test(body[i]!)) {
    return i;
  }
  let depthParen = 0;
  let depthBracket = 0;
  while (i < body.length) {
    const c = body[i]!;
    if (c === '"' || c === "'") {
      i = skipJsonQuotedString(body, i);
      continue;
    }
    if (c === '(') {
      depthParen++;
      i++;
      continue;
    }
    if (c === ')') {
      depthParen = Math.max(0, depthParen - 1);
      i++;
      continue;
    }
    if (c === '[') {
      depthBracket++;
      i++;
      continue;
    }
    if (c === ']') {
      depthBracket = Math.max(0, depthBracket - 1);
      i++;
      continue;
    }
    if (depthParen === 0 && depthBracket === 0) {
      if (c === '{' || c === '}' || c === ',') {
        break;
      }
      if (/\s/.test(c)) {
        let k = i;
        while (k < body.length && /\s/.test(body[k]!)) {
          k++;
        }
        // Whitespace before `->method` stays inside this expression.
        if (body.slice(k, k + 2) === '->') {
          i = k;
          continue;
        }
        break;
      }
    }
    i++;
  }
  return i;
}

export function skipJsonSelectionWs(body: string, i: number): number {
  while (i < body.length && /\s/.test(body[i]!)) {
    i++;
  }
  return i;
}

export function collectLeafPathsFromInlineBody(body: string, prefix: string[]): string[][] {
  const paths: string[][] = [];
  let i = 0;
  while (i < body.length) {
    i = skipJsonSelectionWs(body, i);
    if (i >= body.length) {
      break;
    }
    const nameMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
    if (!nameMatch) {
      i++;
      continue;
    }
    const name = nameMatch[1]!;
    i += name.length;
    i = skipJsonSelectionWs(body, i);
    // `alias: source` / `alias: source { … }` — parent deps follow the source path.
    if (body[i] === ':') {
      i++;
      i = skipJsonSelectionWs(body, i);
      const srcMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
      if (!srcMatch) {
        continue;
      }
      const src = srcMatch[1]!;
      i += src.length;
      i = skipJsonSelectionWs(body, i);
      if (body[i] === '{') {
        i++;
        let depth = 1;
        const innerStart = i;
        while (i < body.length && depth > 0) {
          const ch = body[i]!;
          if (ch === '{') {
            depth++;
          } else if (ch === '}') {
            depth--;
          }
          i++;
        }
        const inner = body.slice(innerStart, Math.max(innerStart, i - 1));
        paths.push(...collectLeafPathsFromInlineBody(inner, [...prefix, src]));
      } else {
        paths.push([...prefix, src]);
      }
      continue;
    }
    if (body[i] === '{') {
      i++;
      let depth = 1;
      const innerStart = i;
      while (i < body.length && depth > 0) {
        const ch = body[i]!;
        if (ch === '{') {
          depth++;
        } else if (ch === '}') {
          depth--;
        }
        i++;
      }
      const inner = body.slice(innerStart, Math.max(innerStart, i - 1));
      paths.push(...collectLeafPathsFromInlineBody(inner, [...prefix, name]));
    } else {
      paths.push([...prefix, name]);
    }
  }
  return paths;
}

/** Peel one balanced outer `{ … }` wrapper when it spans the whole selection. */
export function peelOuterJsonSelectionObjectLocal(selection: string): string {
  const body = selection.trim();
  if (!body.startsWith('{') || !body.endsWith('}')) {
    return body;
  }
  let depth = 0;
  for (let i = 0; i < body.length; i++) {
    const c = body[i]!;
    if (c === '"' || c === "'") {
      i = skipJsonQuotedString(body, i) - 1;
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
  return body.slice(1, -1);
}
