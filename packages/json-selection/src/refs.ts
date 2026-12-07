/** Whether `needle` appears outside JSONSelection string literals. */
export function jsonSelectionReferencesOutsideQuotes(
  selection: string,
  needle: '$batch' | '$this' | '$args',
): boolean {
  let inSingle = false;
  let inDouble = false;
  let escape = false;
  for (let i = 0; i <= selection.length - needle.length; i++) {
    const c = selection[i]!;
    if (escape) {
      escape = false;
      continue;
    }
    if ((inSingle || inDouble) && c === '\\') {
      escape = true;
      continue;
    }
    if (!inDouble && c === "'") {
      inSingle = !inSingle;
      continue;
    }
    if (!inSingle && c === '"') {
      inDouble = !inDouble;
      continue;
    }
    if (inSingle || inDouble) {
      continue;
    }
    if (!selection.startsWith(needle, i)) {
      continue;
    }
    const before = i > 0 ? selection[i - 1]! : '';
    const after = selection[i + needle.length];
    if (/[A-Za-z0-9_$]/.test(before)) {
      continue;
    }
    if (after != null && /[A-Za-z0-9_$]/.test(after)) {
      continue;
    }
    return true;
  }
  return false;
}

const BATCH_SIMPLE_PATH = /\$batch\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;

/**
 * Join key for a `$batch` JSONSelection: `$batch.path`, `$batch.path { leaf }` →
 * `path.leaf` when exactly one nested leaf, or a single-field `$batch { key }`.
 * Multiple brace leaves without a unique `$batch.path` key are ambiguous.
 */
export function joinKeyFieldFromBatchJsonSelection(
  selection: string | undefined,
): string | undefined {
  if (!selection?.trim()) {
    return undefined;
  }
  const trimmed = stripQuotedRegions(selection.trim());
  const braceHits = collectBatchBraceSelections(trimmed);
  const dotMatch = BATCH_SIMPLE_PATH.exec(trimmed);
  BATCH_SIMPLE_PATH.lastIndex = 0;
  const fromDot = dotMatch?.[1];
  if (fromDot) {
    const braceOnDot = braceHits.find(h => h.prefix.join('.') === fromDot);
    if (!braceOnDot) {
      return fromDot;
    }
    const leaves = collectBraceLeafPaths(braceOnDot.body, []);
    if (leaves.length === 1 && leaves[0]!.length) {
      return [...braceOnDot.prefix, ...leaves[0]!].join('.');
    }
    return leaves.length === 0 ? fromDot : undefined;
  }
  const candidates = new Set<string>();
  for (const hit of braceHits) {
    for (const leaf of collectBraceLeafPaths(hit.body, hit.prefix)) {
      if (leaf.length) {
        candidates.add(leaf.join('.'));
      }
    }
  }
  return candidates.size === 1 ? [...candidates][0] : undefined;
}

function collectBatchBraceSelections(selection: string): Array<{ prefix: string[]; body: string }> {
  const hits: Array<{ prefix: string[]; body: string }> = [];
  let i = 0;
  while (i < selection.length) {
    if (!selection.startsWith('$batch', i)) {
      i++;
      continue;
    }
    const boundary = selection[i + 6];
    if (boundary != null && /[A-Za-z0-9_$]/.test(boundary)) {
      i++;
      continue;
    }
    let j = i + 6;
    while (j < selection.length && /\s/.test(selection[j]!)) {
      j++;
    }
    const prefix: string[] = [];
    while (selection[j] === '.') {
      j++;
      const m = /^([A-Za-z_][\w]*)/.exec(selection.slice(j));
      if (!m) {
        break;
      }
      prefix.push(m[1]!);
      j += m[1]!.length;
      while (j < selection.length && /\s/.test(selection[j]!)) {
        j++;
      }
    }
    if (selection[j] !== '{') {
      i = Math.max(j, i + 1);
      continue;
    }
    j++;
    let depth = 1;
    const bodyStart = j;
    while (j < selection.length && depth > 0) {
      const ch = selection[j]!;
      if (ch === '{') {
        depth++;
      } else if (ch === '}') {
        depth--;
      }
      j++;
    }
    if (depth === 0) {
      hits.push({ prefix, body: selection.slice(bodyStart, j - 1) });
    }
    i = j;
  }
  return hits;
}

function collectBraceLeafPaths(body: string, prefix: string[]): string[][] {
  const paths: string[][] = [];
  let i = 0;
  while (i < body.length) {
    while (i < body.length && /\s/.test(body[i]!)) {
      i++;
    }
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
    while (i < body.length && /\s/.test(body[i]!)) {
      i++;
    }
    if (body[i] === ':') {
      // Skip `alias: source` — walk the source name as the leaf when simple.
      i++;
      while (i < body.length && /\s/.test(body[i]!)) {
        i++;
      }
      const src = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
      if (src) {
        i += src[1]!.length;
        while (i < body.length && /\s/.test(body[i]!)) {
          i++;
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
            ...collectBraceLeafPaths(body.slice(innerStart, Math.max(innerStart, i - 1)), [
              ...prefix,
              src[1]!,
            ]),
          );
        } else {
          paths.push([...prefix, src[1]!]);
        }
      }
      continue;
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
        ...collectBraceLeafPaths(body.slice(innerStart, Math.max(innerStart, i - 1)), [
          ...prefix,
          name,
        ]),
      );
    } else {
      paths.push([...prefix, name]);
    }
  }
  return paths;
}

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

function stripQuotedRegions(selection: string): string {
  let out = '';
  let inSingle = false;
  let inDouble = false;
  let escape = false;
  for (let i = 0; i < selection.length; i++) {
    const c = selection[i]!;
    if (escape) {
      out += inSingle || inDouble ? ' ' : c;
      escape = false;
      continue;
    }
    if ((inSingle || inDouble) && c === '\\') {
      escape = true;
      out += ' ';
      continue;
    }
    if (!inDouble && c === "'") {
      inSingle = !inSingle;
      out += ' ';
      continue;
    }
    if (!inSingle && c === '"') {
      inDouble = !inDouble;
      out += ' ';
      continue;
    }
    if (inSingle || inDouble) {
      out += ' ';
      continue;
    }
    out += c;
  }
  return out;
}

function skipQuotedStringEnd(body: string, i: number): number {
  const quote = body[i]!;
  let j = i + 1;
  let escape = false;
  while (j < body.length) {
    const ch = body[j]!;
    if (escape) {
      escape = false;
      j++;
      continue;
    }
    if (ch === '\\') {
      escape = true;
      j++;
      continue;
    }
    if (ch === quote) {
      return j + 1;
    }
    j++;
  }
  return body.length;
}
