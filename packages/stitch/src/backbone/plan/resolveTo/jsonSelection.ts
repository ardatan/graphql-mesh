import type { GraphQLSchema } from 'graphql';
import {
  applySelection,
  jsonSelectionReferencesOutsideQuotes,
  topLevelJsonSelectionArgNames,
  type JSONSelectionExtras,
} from '@graphql-mesh/json-selection';
import { parentFieldPathFromRootInterpolationKey } from './config.js';

const THIS_DOT_PATH = /\$this\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;
// Capture dotted suffix after a quoted bracket key (`$this["profile"].id`).
const THIS_BRACKET_PATH = /\$this\[["']([A-Za-z_][\w]*)["']\]((?:\.[A-Za-z_][\w]*)*)/g;
const BATCH_DOT_PATH = /\$batch\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;
const THIS_PATH_AFTER_COLON = /^\$this\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/;
const TOP_LEVEL_ARG_NAME = /^([_A-Za-z][_0-9A-Za-z]*)/;

export function isResolveToJsonSourceArgs(sourceArgs: unknown): sourceArgs is string {
  return typeof sourceArgs === 'string' && sourceArgs.trim().length > 0;
}

export function resolveToJsonSourceArgsUsesBatch(selection: string): boolean {
  return jsonSelectionReferencesOutsideQuotes(selection, '$batch');
}

export function resolveToJsonSourceArgsUsesThis(selection: string): boolean {
  return jsonSelectionReferencesOutsideQuotes(selection, '$this');
}

/**
 * Parent join-key path for a `$batch` JSONSelection.
 * Prefers `$batch.path` (and `$batch.path { singleLeaf }` → `path.singleLeaf`).
 * Bare `$batch { … }` yields a key only when exactly one leaf path is present.
 */
export function joinKeyFieldFromBatchSourceArgs(selection: string | undefined): string | undefined {
  if (!selection?.trim()) {
    return undefined;
  }
  // Prefer the stitch leaf scanner (alias-aware brace bodies) over the shared
  // `$batch.path` helper so `$batch.path { leaf }` and `$batch { key }` agree
  // with plan-time dep injection.
  const stripped = blankQuotedRegions(selection);
  BATCH_DOT_PATH.lastIndex = 0;
  const fromDot = BATCH_DOT_PATH.exec(stripped)?.[1];
  BATCH_DOT_PATH.lastIndex = 0;
  const braceHits = collectVarBraceSelections(selection).filter(h => h.varName === '$batch');
  if (fromDot) {
    const braceOnDot = braceHits.find(h => h.prefix.join('.') === fromDot);
    if (!braceOnDot) {
      return fromDot;
    }
    const leaves = collectLeafPathsFromInlineBody(braceOnDot.body, []);
    if (leaves.length === 1 && leaves[0]!.length) {
      return [...braceOnDot.prefix, ...leaves[0]!].join('.');
    }
    // Multiple (or zero) nested leaves under `$batch.path { … }` are ambiguous.
    return leaves.length === 0 ? fromDot : undefined;
  }
  const candidates = new Set<string>();
  for (const hit of braceHits) {
    for (const leaf of collectLeafPathsFromInlineBody(hit.body, hit.prefix)) {
      if (leaf.length) {
        candidates.add(leaf.join('.'));
      }
    }
  }
  return candidates.size === 1 ? [...candidates][0] : undefined;
}

/** Blank quoted regions with a linear scan (avoids CodeQL js/polynomial-redos). */
function blankQuotedRegions(selection: string): string {
  let out = '';
  let i = 0;
  while (i < selection.length) {
    const c = selection[i]!;
    if (c === '"' || c === "'") {
      const end = skipJsonQuotedString(selection, i);
      out += ' '.repeat(end - i);
      i = end;
      continue;
    }
    out += c;
    i++;
  }
  return out;
}

/**
 * Every parent field path a `$batch` JSONSelection reads: `$batch.path` dots and
 * leaves inside `$batch { … }` / `$batch.path { … }` braces.
 */
export function batchFieldPathsFromJsonSelection(selection: string | undefined): string[] {
  if (!selection?.trim()) {
    return [];
  }
  const paths = new Set<string>();
  const stripped = blankQuotedRegions(selection);
  for (const m of stripped.matchAll(BATCH_DOT_PATH)) {
    paths.add(m[1]!);
  }
  for (const hit of collectVarBraceSelections(selection)) {
    if (hit.varName !== '$batch') {
      continue;
    }
    for (const leaf of collectLeafPathsFromInlineBody(hit.body, hit.prefix)) {
      if (leaf.length) {
        paths.add(leaf.join('.'));
      }
    }
  }
  return [...paths];
}

function skipJsonQuotedString(selection: string, start: number): number {
  const quote = selection[start]!;
  let i = start + 1;
  let escape = false;
  while (i < selection.length) {
    const c = selection[i]!;
    if (escape) {
      escape = false;
      i++;
      continue;
    }
    if (c === '\\') {
      escape = true;
      i++;
      continue;
    }
    if (c === quote) {
      return i + 1;
    }
    i++;
  }
  return selection.length;
}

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

export function resolveToJsonSelectionsNeedFieldArgs(
  ...selections: Array<string | undefined>
): boolean {
  return selections.some(s => s != null && jsonSelectionReferencesOutsideQuotes(s, '$args'));
}

/** Dotted `resultSelection` paths (`items.0.name`), not JSONSelection expressions. */
export function isResolveToDottedResultSelection(selection: string): boolean {
  const sel = selection.trim();
  if (!sel || sel.includes('{') || sel.includes('->') || sel.includes('$')) {
    return false;
  }
  return sel.split('.').every(seg => /^\d+$/.test(seg) || /^[A-Za-z_][\w]*$/.test(seg));
}

/**
 * Top-level `out: in` mappings from a JSON `resultSelection` (linear scan).
 * Nested mappings stay nested and are not folded into the root map.
 * Example: `name: displayName` → `{ name: 'displayName' }`.
 */
export function topLevelResultFieldMappings(selection: string | undefined): Record<string, string> {
  const out: Record<string, string> = {};
  if (!selection?.trim() || isResolveToDottedResultSelection(selection)) {
    return out;
  }
  const body = blankQuotedRegions(selection);
  let depth = 0;
  let i = 0;
  while (i < body.length) {
    const c = body[i]!;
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
    // Only root-level `out: in` pairs (nested aliases must not rewrite root fields).
    if (depth !== 0) {
      i++;
      continue;
    }
    const nameMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
    if (!nameMatch || (i > 0 && !/[\s{,]/.test(body[i - 1]!))) {
      i++;
      continue;
    }
    const outKey = nameMatch[1]!;
    let j = i + outKey.length;
    while (j < body.length && /\s/.test(body[j]!)) {
      j++;
    }
    if (body[j] !== ':') {
      i = Math.max(j, i + 1);
      continue;
    }
    j++;
    while (j < body.length && /\s/.test(body[j]!)) {
      j++;
    }
    if (body[j] === '$') {
      i = j + 1;
      continue;
    }
    const inMatch = /^([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/.exec(body.slice(j));
    if (!inMatch) {
      i = j + 1;
      continue;
    }
    out[outKey] = inMatch[1]!;
    i = j + inMatch[1]!.length;
  }
  return out;
}

/**
 * Source field paths a JSON `resultSelection` reads, including nested remaps
 * under a source parent (`profile: account { name: displayName }` →
 * `account.displayName`). Linear brace-aware scan.
 */
export function remoteFieldPathsFromResultJsonSelection(selection: string | undefined): string[][] {
  if (!selection?.trim() || isResolveToDottedResultSelection(selection)) {
    return [];
  }
  return collectResultJsonSourcePaths(blankQuotedRegions(selection), []);
}

const PAYLOAD_DOLLAR_PATH = /(?:\$\.|\$root\.)([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;

/**
 * `$.enabled` / `$root.enabled` payload paths inside an RHS expression.
 * Method args bind `@` to the transformed value (`->map`, `->filter`, …) while
 * `$` stays the enclosing payload, so `$` paths here remain outer dependencies.
 * `@` / `@.field` never match this scanner and do not add remote fields.
 */
function payloadDollarPathsInExpr(expr: string, prefix: string[]): string[][] {
  const out: string[][] = [];
  const stripped = blankQuotedRegions(expr);
  for (const m of stripped.matchAll(PAYLOAD_DOLLAR_PATH)) {
    const parts = m[1]!.split('.').filter(Boolean);
    if (parts.length) {
      out.push([...prefix, ...parts]);
    }
  }
  return out;
}

function collectResultJsonSourcePaths(body: string, prefix: string[]): string[][] {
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
    const outKey = nameMatch[1]!;
    i += outKey.length;
    i = skipJsonSelectionWs(body, i);
    // Default: selecting `outKey` from the current payload object.
    let sourceParts: string[] | null = [...prefix, outKey];
    let extraPayloadPaths: string[][] = [];
    if (body[i] === ':') {
      i++;
      i = skipJsonSelectionWs(body, i);
      if (body[i] === '{') {
        // Synthesized object (`profile: { name: displayName }`): nested paths
        // read from the current payload, not under the output key.
        sourceParts = [...prefix];
      } else if (body[i] === '$') {
        // `$.displayName` / `$root.displayName` are payload paths; `$args` /
        // `$this` / `$context` / `$env` / `$batch` are not remote source fields.
        // Also collect `$.…` inside `->method($.arg)` on the same RHS.
        const rhsStart = i;
        i = consumeJsonSelectionRhsExpr(body, rhsStart);
        const expr = body.slice(rhsStart, i);
        const dollarPaths = payloadDollarPathsInExpr(expr, prefix);
        if (dollarPaths.length) {
          sourceParts = dollarPaths[0]!;
          extraPayloadPaths = dollarPaths.slice(1);
        } else {
          sourceParts = null;
        }
      } else {
        const rhsStart = i;
        const inMatch = /^([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/.exec(body.slice(i));
        i = consumeJsonSelectionRhsExpr(body, rhsStart);
        const expr = body.slice(rhsStart, i);
        if (inMatch) {
          sourceParts = [...prefix, ...inMatch[1]!.split('.').filter(Boolean)];
        } else {
          sourceParts = null;
        }
        // `active->and($.enabled)` must also fetch `enabled`.
        extraPayloadPaths = payloadDollarPathsInExpr(expr, prefix);
      }
      i = skipJsonSelectionWs(body, i);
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
      if (sourceParts == null) {
        // External variable with a nested body: ignore for remote deps.
        continue;
      }
      const nested = collectResultJsonSourcePaths(inner, sourceParts);
      if (nested.length) {
        paths.push(...nested);
      } else if (sourceParts.length) {
        paths.push(sourceParts);
      }
      paths.push(...extraPayloadPaths);
    } else if (sourceParts != null) {
      paths.push(sourceParts);
      paths.push(...extraPayloadPaths);
    } else if (extraPayloadPaths.length) {
      paths.push(...extraPayloadPaths);
    }
  }
  return paths;
}

type VarBraceSelection = {
  varName: '$this' | '$batch';
  /** Dotted segments between the var and `{` (`$this.author` → `['author']`). */
  prefix: string[];
  body: string;
};

/**
 * `$this` / `$batch` occurrences followed by an optional dotted path and a
 * `{ … }` sub-selection (quote-masked scan).
 */
function collectVarBraceSelections(selection: string): VarBraceSelection[] {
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
function consumeJsonSelectionRhsExpr(body: string, start: number): number {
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

function skipJsonSelectionWs(body: string, i: number): number {
  while (i < body.length && /\s/.test(body[i]!)) {
    i++;
  }
  return i;
}

function collectLeafPathsFromInlineBody(body: string, prefix: string[]): string[][] {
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

export function validateResolveToJsonSourceArgsMix(
  selection: string,
  locationLabel: string,
  errors: string[],
): void {
  if (resolveToJsonSourceArgsUsesBatch(selection) && resolveToJsonSourceArgsUsesThis(selection)) {
    errors.push(
      `@resolveTo on ${locationLabel} mixes $this and $batch in sourceArgs JSONSelection`,
    );
  }
}

/** When `$batch` is a parent list, `$batch.field` collects that field from each parent. */
export function resolveToBatchVar(parents: Record<string, any>[]): Record<string, any> {
  return new Proxy(parents, {
    get(target, prop, receiver) {
      if (typeof prop === 'symbol') {
        return Reflect.get(target, prop, receiver);
      }
      if (typeof prop === 'string' && /^\d+$/.test(prop)) {
        return Reflect.get(target, prop, receiver);
      }
      if (typeof prop === 'string') {
        // Prefer projecting own parent fields even when the name collides with
        // Array.prototype (e.g. `$batch.length` → `[10, 20]`, not `2`).
        const anyHasOwn = target.some(
          item => item != null && Object.prototype.hasOwnProperty.call(item, prop),
        );
        if (anyHasOwn) {
          const out: any[] = [];
          for (const item of target) {
            out.push(item?.[prop]);
          }
          return out;
        }
        if (prop === 'length' || prop in Array.prototype) {
          const value = Reflect.get(target, prop, receiver);
          return typeof value === 'function' ? value.bind(target) : value;
        }
        const out: any[] = [];
        for (const item of target) {
          out.push(item?.[prop]);
        }
        return out;
      }
      return Reflect.get(target, prop, receiver);
    },
  }) as unknown as Record<string, any>;
}

export function resolveToSelectionVars(
  resolverData: Record<string, any>,
  batch?: unknown,
): NonNullable<JSONSelectionExtras['vars']> {
  const vars: NonNullable<JSONSelectionExtras['vars']> = {
    args: resolverData.args ?? Object.create(null),
    thisValue: resolverData.root,
    env: resolverData.env ?? Object.create(null),
    context: resolverData.context,
  };
  if (batch !== undefined) {
    vars.batch = Array.isArray(batch)
      ? resolveToBatchVar(batch as Record<string, any>[])
      : (batch as Record<string, any>);
  }
  return vars;
}

/** Evaluate a Connectors-style JSONSelection for `@resolveTo` (args or result mapping). */
export function applyResolveToJsonSelection(
  selection: string | undefined,
  resolverData: Record<string, any>,
  payloadRoot: unknown = Object.create(null),
  batch?: unknown,
): unknown {
  if (selection == null || !String(selection).trim()) {
    return undefined;
  }
  return applySelection(String(selection).trim(), payloadRoot, {
    vars: resolveToSelectionVars(resolverData, batch),
  });
}

/** Top-level subgraph argument names declared in a JSONSelection object body. */
export function subgraphArgNamesFromJsonSelection(selection: string | undefined): string[] {
  return topLevelJsonSelectionArgNames(selection);
}

/**
 * Nested JSONSelection body under a top-level `outKey: source { ... }` or
 * `outKey { ... }` mapping, for recursive client-selection rewrites.
 */
export function nestedResultSelectionForField(
  selection: string | undefined,
  outKey: string,
): string | undefined {
  if (!selection?.trim() || isResolveToDottedResultSelection(selection)) {
    return undefined;
  }
  const body = blankQuotedRegions(selection);
  let i = 0;
  let depth = 0;
  while (i < body.length) {
    const c = body[i]!;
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
    if (depth !== 0) {
      i++;
      continue;
    }
    const nameMatch = /^([A-Za-z_][\w]*)/.exec(body.slice(i));
    if (!nameMatch || (i > 0 && !/[\s{,]/.test(body[i - 1]!))) {
      i++;
      continue;
    }
    const key = nameMatch[1]!;
    let j = i + key.length;
    while (j < body.length && /\s/.test(body[j]!)) {
      j++;
    }
    if (body[j] === ':') {
      j++;
      while (j < body.length && /\s/.test(body[j]!)) {
        j++;
      }
      if (body[j] !== '{') {
        // Consume only this mapping's source expression before an optional body.
        j = consumeJsonSelectionRhsExpr(body, j);
        while (j < body.length && /\s/.test(body[j]!)) {
          j++;
        }
      }
    }
    if (body[j] === '{') {
      j++;
      let innerDepth = 1;
      const innerStart = j;
      while (j < body.length && innerDepth > 0) {
        if (body[j] === '{') innerDepth++;
        else if (body[j] === '}') innerDepth--;
        j++;
      }
      if (key === outKey) {
        return selection.slice(innerStart, Math.max(innerStart, j - 1));
      }
      i = j;
      continue;
    }
    i = Math.max(j, i + 1);
  }
  return undefined;
}

/** Map top-level subgraph argument names to parent paths declared as `arg: $this.path`. */
function peelOuterJsonSelectionObjectLocal(selection: string): string {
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

export function argsFromParentFromJsonSelection(
  selection: string | undefined,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!selection?.trim()) {
    return out;
  }
  // Linear scan at brace depth 0 (not `(?:^|[\\n\\r])\\s*…` regex) - CodeQL js/polynomial-redos.
  // Nested aliases such as `input: {\n  id: $this.authorId\n}` must not become
  // top-level `argsFromParent` entries. Peel one whole-selection `{…}` wrapper
  // so top-level entries inside an object literal are still discovered.
  const body = peelOuterJsonSelectionObjectLocal(selection);
  let i = 0;
  let depth = 0;
  while (i < body.length) {
    const c = body[i]!;
    if (c === '"' || c === "'") {
      i = skipJsonQuotedString(body, i);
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
    if (depth !== 0) {
      i++;
      continue;
    }
    if (i > 0 && !/[\s,{]/.test(body[i - 1]!)) {
      i++;
      continue;
    }
    const nameMatch = TOP_LEVEL_ARG_NAME.exec(body.slice(i));
    if (!nameMatch) {
      i++;
      continue;
    }
    const argName = nameMatch[1]!;
    let j = i + argName.length;
    while (j < body.length && (body[j] === ' ' || body[j] === '\t')) {
      j++;
    }
    if (body[j] !== ':') {
      i = Math.max(j, i + 1);
      continue;
    }
    j++;
    while (j < body.length && /\s/.test(body[j]!)) {
      j++;
    }
    const pathMatch = THIS_PATH_AFTER_COLON.exec(body.slice(j));
    if (pathMatch) {
      out[argName] = pathMatch[1]!;
      i = j + pathMatch[0].length;
      continue;
    }
    i = Math.max(j, i + 1);
  }
  return out;
}

/** Parent field paths referenced via `$this` inside a JSONSelection (plan deps). */
export function parentPathsFromJsonSelection(
  selection: string | undefined,
  schema?: GraphQLSchema,
  parentTypeName?: string,
): string[][] {
  if (!selection?.trim()) {
    return [];
  }
  // Match `$batch` deps: ignore `$this` inside quoted string literals.
  const unquoted = blankQuotedRegions(selection);
  const paths: string[][] = [];
  const addPath = (dotPath: string) => {
    const parts = dotPath.split('.').filter(Boolean);
    if (parts.length) {
      paths.push(parts);
    }
  };
  for (const m of unquoted.matchAll(THIS_DOT_PATH)) {
    addPath(m[1]!);
  }
  // Bracket keys are quoted (`$this["profile"]`); matching on the masked
  // string would blank the key and miss the dependency. Match the original,
  // then keep only hits whose `$` survived masking (outside string literals).
  for (const m of selection.matchAll(THIS_BRACKET_PATH)) {
    if (m.index != null && unquoted[m.index] === '$') {
      addPath(`${m[1]!}${m[2] ?? ''}`);
    }
  }
  // `$this { … }` and `$this.path { … }` leaves (nested under the parent path).
  for (const hit of collectVarBraceSelections(selection)) {
    if (hit.varName !== '$this') {
      continue;
    }
    for (const leaf of collectLeafPathsFromInlineBody(hit.body, hit.prefix)) {
      const fieldPath = parentFieldPathFromRootInterpolationKey(
        `root.${leaf.join('.')}`,
        schema,
        parentTypeName,
      );
      if (fieldPath?.length) {
        paths.push(fieldPath);
      } else {
        paths.push(leaf);
      }
    }
  }
  return paths;
}
