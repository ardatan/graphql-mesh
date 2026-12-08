import { stripQuotedRegions } from './quotes.js';

const BATCH_SIMPLE_PATH = /\$batch\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;
const BATCH_DOT_PATH_GLOBAL = /\$batch\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;

/**
 * Every parent / entity field path a `$batch` JSONSelection reads:
 * `$batch.path` dots, `$batch["id"]` brackets, and leaves inside
 * `$batch { … }` / `$batch.path { … }` braces.
 */
export function batchFieldPathsFromJsonSelection(selection: string | undefined): string[] {
  if (!selection?.trim()) {
    return [];
  }
  const paths = new Set<string>();
  // Rewrite `$batch["a"]["b"]` → `$batch.a.b` before quote stripping so bracket
  // keys are not treated as ordinary string literals.
  const normalized = rewriteBatchBracketAccessors(selection);
  const stripped = stripQuotedRegions(normalized);
  for (const m of stripped.matchAll(BATCH_DOT_PATH_GLOBAL)) {
    paths.add(m[1]!);
  }
  for (const hit of collectBatchBraceSelections(stripped)) {
    for (const leaf of collectBraceLeafPaths(hit.body, hit.prefix)) {
      if (leaf.length) {
        paths.add(leaf.join('.'));
      }
    }
  }
  return [...paths];
}

/**
 * Drop path prefixes when a longer leaf exists (`author` when `author.id` is present).
 * Connect rematch needs only leaves; Stitch plan deps keep full
 * {@link batchFieldPathsFromJsonSelection} including prefixes.
 */
export function preferBatchLeafPaths(paths: readonly string[]): string[] {
  return paths.filter(p => !paths.some(other => other !== p && other.startsWith(`${p}.`)));
}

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
  const trimmed = stripQuotedRegions(rewriteBatchBracketAccessors(selection.trim()));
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

/**
 * Quote-aware rewrite of `$batch["id"]` / `$batch['a']['b']` into dotted form.
 * Skips `$batch` that appears inside JSONSelection string literals.
 */
function rewriteBatchBracketAccessors(selection: string): string {
  let out = '';
  let i = 0;
  let inSingle = false;
  let inDouble = false;
  let escape = false;
  while (i < selection.length) {
    const c = selection[i]!;
    if (escape) {
      out += c;
      escape = false;
      i++;
      continue;
    }
    if ((inSingle || inDouble) && c === '\\') {
      out += c;
      escape = true;
      i++;
      continue;
    }
    if (!inDouble && c === "'") {
      inSingle = !inSingle;
      out += c;
      i++;
      continue;
    }
    if (!inSingle && c === '"') {
      inDouble = !inDouble;
      out += c;
      i++;
      continue;
    }
    if (
      !inSingle &&
      !inDouble &&
      selection.startsWith('$batch', i) &&
      (i === 0 || !/[A-Za-z0-9_$]/.test(selection[i - 1]!)) &&
      (selection[i + 6] == null || !/[A-Za-z0-9_$]/.test(selection[i + 6]!))
    ) {
      out += '$batch';
      i += 6;
      while (i < selection.length) {
        while (i < selection.length && /\s/.test(selection[i]!)) {
          i++;
        }
        if (selection[i] !== '[') {
          break;
        }
        i++;
        while (i < selection.length && /\s/.test(selection[i]!)) {
          i++;
        }
        const quote = selection[i];
        if (quote !== '"' && quote !== "'") {
          break;
        }
        i++;
        let key = '';
        while (i < selection.length && selection[i] !== quote) {
          if (selection[i] === '\\') {
            i++;
          }
          if (i < selection.length) {
            key += selection[i]!;
            i++;
          }
        }
        if (selection[i] === quote) {
          i++;
        }
        while (i < selection.length && /\s/.test(selection[i]!)) {
          i++;
        }
        if (selection[i] === ']') {
          i++;
        }
        if (key && /^[A-Za-z_][\w]*$/.test(key)) {
          out += `.${key}`;
        }
      }
      continue;
    }
    out += c;
    i++;
  }
  return out;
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
      // `alias: source` — keep the full dotted source (`organization.id`).
      i++;
      while (i < body.length && /\s/.test(body[i]!)) {
        i++;
      }
      const src = /^([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/.exec(body.slice(i));
      if (src) {
        i += src[1]!.length;
        while (i < body.length && /\s/.test(body[i]!)) {
          i++;
        }
        const srcParts = src[1]!.split('.');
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
              ...srcParts,
            ]),
          );
        } else {
          paths.push([...prefix, ...srcParts]);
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
