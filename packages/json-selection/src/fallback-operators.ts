/**
 * Top-level `??` / `?!` fallback operators shared by JSONSelection `$()` bodies
 * and Mesh braced string templates.
 *
 * Semantics:
 * - `??` uses the right side when the left is `null` or `undefined`
 * - `?!` uses the right side only when the left is `undefined` (keeps explicit `null`)
 *
 * Scanning is a linear depth/quote walk (not nested-quantifier regex) for CodeQL.
 */

export type FallbackOperator = '??' | '?!';

export type FallbackSplit = {
  left: string;
  op: FallbackOperator;
  right: string;
  /** Index of `op` within the trimmed expression. */
  opIndex: number;
};

/**
 * Whether `"` / `'` at this position can open a string literal.
 * Apostrophes inside dotted identifier paths (`headers.x'tenant`) stay literal.
 */
export function canStartStringLiteral(prev: string | undefined): boolean {
  if (prev == null || /\s/.test(prev)) {
    return true;
  }
  // Punctuation that introduces a literal (after ops, brackets, separators).
  return '([{,:=!<>|&+*/%~^?;'.includes(prev);
}

/**
 * Find the first top-level `??` or `?!` in `expr`, skipping quoted strings and
 * nested `()` / `[]` / `{}`. Returns null when none is present.
 */
export function splitFallbackOperator(expr: string): FallbackSplit | null {
  const trimmed = expr.trim();
  if (!trimmed) {
    return null;
  }
  let depth = 0;
  for (let i = 0; i < trimmed.length; i++) {
    const c = trimmed[i];
    if ((c === '"' || c === "'") && canStartStringLiteral(i > 0 ? trimmed[i - 1] : undefined)) {
      const q = c;
      i++;
      while (i < trimmed.length && trimmed[i] !== q) {
        if (trimmed[i] === '\\') i++;
        i++;
      }
      continue;
    }
    if (c === '(' || c === '[' || c === '{') depth++;
    else if (c === ')' || c === ']' || c === '}') depth--;
    else if (depth === 0 && c === '?') {
      const op = trimmed.slice(i, i + 2);
      if (op === '??' || op === '?!') {
        return {
          left: trimmed.slice(0, i).trim(),
          op,
          right: trimmed.slice(i + 2).trim(),
          opIndex: i,
        };
      }
    }
  }
  return null;
}

/** Whether `left` should be replaced by the right-hand side for the given operator. */
export function needsFallback(op: FallbackOperator, left: unknown): boolean {
  if (op === '??') {
    return left == null;
  }
  return left === undefined;
}

/** Apply `??` / `?!` using already-evaluated left and right values. */
export function applyFallbackOperator(
  op: FallbackOperator,
  left: unknown,
  right: unknown,
): unknown {
  return needsFallback(op, left) ? right : left;
}
