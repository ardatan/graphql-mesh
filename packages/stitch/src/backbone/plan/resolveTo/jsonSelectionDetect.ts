import { jsonSelectionReferencesOutsideQuotes } from '@graphql-mesh/json-selection';
import {
  collectLeafPathsFromInlineBody,
  collectVarBraceSelections,
} from './jsonSelectionBrace.js';
import { blankQuotedRegions } from './jsonSelectionQuote.js';

const BATCH_DOT_PATH = /\$batch\.([A-Za-z_][\w]*(?:\.[A-Za-z_][\w]*)*)/g;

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
