import { skipJsonQuotedString } from './jsonSelectionQuote.js';

/**
 * Rewrite `$this` / `$batch` parent field heads onto `__mesh_rss_*` aliases after
 * requiredSelectionSet isolation. Mirrors `remapRootPathsInResolveToTemplates` for
 * JSONSelection strings. Quoted literals are left unchanged.
 */
export function remapJsonSelectionParentRefs(
  selection: string | undefined,
  remaps: Record<string, string>,
): string | undefined {
  if (selection == null || !Object.keys(remaps).length) {
    return selection;
  }
  const lookup = (name: string): string | undefined =>
    Object.hasOwn(remaps, name) ? remaps[name] : undefined;

  let out = '';
  let i = 0;
  while (i < selection.length) {
    const c = selection[i]!;
    if (c === '"' || c === "'") {
      const end = skipJsonQuotedString(selection, i);
      out += selection.slice(i, end);
      i = end;
      continue;
    }
    const isThis = selection.startsWith('$this', i);
    const isBatch = !isThis && selection.startsWith('$batch', i);
    if (!isThis && !isBatch) {
      out += c;
      i++;
      continue;
    }
    const ns = isThis ? '$this' : '$batch';
    const afterNs = i + ns.length;
    const boundary = selection[afterNs];
    if (boundary != null && /[A-Za-z0-9_$]/.test(boundary)) {
      out += c;
      i++;
      continue;
    }
    out += ns;
    i = afterNs;
    while (i < selection.length && /\s/.test(selection[i]!)) {
      out += selection[i]!;
      i++;
    }
    if (selection[i] === '.') {
      out += '.';
      i++;
      const m = /^([A-Za-z_][\w]*)/.exec(selection.slice(i));
      if (m) {
        out += lookup(m[1]!) ?? m[1]!;
        i += m[1]!.length;
      }
      continue;
    }
    if (selection[i] === '[') {
      const quote = selection[i + 1];
      if (quote === '"' || quote === "'") {
        let name = '';
        let j = i + 2;
        let escape = false;
        let closed = -1;
        while (j < selection.length) {
          const ch = selection[j]!;
          if (escape) {
            name += ch;
            escape = false;
            j++;
            continue;
          }
          if (ch === '\\') {
            escape = true;
            j++;
            continue;
          }
          if (ch === quote && selection[j + 1] === ']') {
            closed = j + 2;
            break;
          }
          name += ch;
          j++;
        }
        if (closed > 0) {
          const to = lookup(name) ?? name;
          out += `[${quote}${to}${quote}]`;
          i = closed;
          continue;
        }
      }
      out += selection[i]!;
      i++;
      continue;
    }
    if (selection[i] === '{') {
      out += '{';
      i++;
      let depth = 1;
      while (i < selection.length && depth > 0) {
        const ch = selection[i]!;
        if (ch === '"' || ch === "'") {
          const end = skipJsonQuotedString(selection, i);
          out += selection.slice(i, end);
          i = end;
          continue;
        }
        if (ch === '{') {
          depth++;
          out += ch;
          i++;
          continue;
        }
        if (ch === '}') {
          depth--;
          out += ch;
          i++;
          continue;
        }
        if (depth === 1) {
          const m = /^([A-Za-z_][\w]*)/.exec(selection.slice(i));
          let pred = i - 1;
          while (pred >= 0 && /\s/.test(selection[pred]!)) {
            pred--;
          }
          const afterColon = pred >= 0 && selection[pred] === ':';
          if (m && (i === 0 || afterColon || /[\s{,]/.test(selection[i - 1]!))) {
            const from = m[1]!;
            const to = lookup(from) ?? from;
            i += from.length;
            if (afterColon) {
              // RHS of `alias: field`: remap the source field only.
              out += to;
              continue;
            }
            let k = i;
            while (k < selection.length && /\s/.test(selection[k]!)) {
              k++;
            }
            // Explicit `alias: field` keeps the alias; RHS remaps above.
            if (selection[k] === ':') {
              out += from;
              continue;
            }
            // Shorthand `profile { id }` → `profile: __mesh_rss_profile { id }`
            // so the mapped object key stays `profile` for the source.
            if (to !== from) {
              out += `${from}: ${to}`;
            } else {
              out += from;
            }
            continue;
          }
        }
        out += ch;
        i++;
      }
      continue;
    }
    // Bare `$this` / `$batch` already emitted; keep scanning.
  }
  return out;
}
