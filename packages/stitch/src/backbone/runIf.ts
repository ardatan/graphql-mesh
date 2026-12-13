import {
  isInputType,
  typeFromAST,
  valueFromAST,
  valueFromASTUntyped,
  type GraphQLSchema,
  type OperationDefinitionNode,
} from 'graphql';
import { coerceLazyVariableValue } from './lazyVariables.js';
import {
  EMPTY_PARALLEL,
  type PlanDraftNode,
  type StitchRunIf,
  type StitchRunIfClause,
} from './types.js';

/**
 * Operation variable defaults from the document AST (plan-time). Execute fills
 * a missing name into the live `variableValues` map on first read.
 * When `schema` is provided, defaults are coerced with their declared input
 * types (e.g. a scalar default for a list type becomes a single-element list).
 */
export function collectVariableDefaults(
  operation: OperationDefinitionNode,
  schema?: GraphQLSchema,
): Record<string, any> | undefined {
  let defaults: Record<string, any> | undefined;
  for (const def of operation.variableDefinitions ?? []) {
    if (def.defaultValue == null) {
      continue;
    }
    if (!defaults) {
      // Prototype-safe so names like `__proto__` stay data properties.
      defaults = Object.create(null);
    }
    const name = def.variable.name.value;
    if (schema != null) {
      const inputType = typeFromAST(schema, def.type);
      if (inputType != null && isInputType(inputType)) {
        try {
          defaults[name] = valueFromAST(def.defaultValue, inputType, defaults);
          continue;
        } catch {
          // Fall through to untyped coercion.
        }
      }
    }
    defaults[name] = valueFromASTUntyped(def.defaultValue, defaults);
  }
  return defaults;
}

/**
 * Resolve one variable, writing a plan default into `variableValues` once when
 * the name is missing/undefined. Own-property checks only — inherited values
 * must not override defaults; explicit `false` / `null` remain valid.
 * Yoga `undefined` ghosts may remain on the map; node-bind skips them via
 * `hasOwnProperty && !== undefined` (no delete here).
 */
export function ensureVariableValue(
  variableValues: Record<string, any>,
  name: string,
  defaults?: Record<string, any>,
): any {
  // Direct executor: coerce this name once, then read the cached value.
  coerceLazyVariableValue(variableValues, name);
  if (Object.prototype.hasOwnProperty.call(variableValues, name)) {
    const own = variableValues[name];
    if (own !== undefined) {
      return own;
    }
  }
  if (defaults != null && Object.prototype.hasOwnProperty.call(defaults, name)) {
    const fallback = defaults[name];
    // Own data property — plain assignment would hit inherited setters for
    // names like `__proto__` and never store the default on the map.
    Object.defineProperty(variableValues, name, {
      value: fallback,
      writable: true,
      enumerable: true,
      configurable: true,
    });
    return fallback;
  }
  return undefined;
}

/**
 * Sentinel AND-group that never matches variable values. Used when
 * simplification collapses to a contradiction (e.g. `v=true` AND `v=false`).
 * Distinct from an absent gate (`undefined`), which means always runnable.
 */
const NEVER_RUN_IF_CLAUSE: StitchRunIfClause = {
  variable: '\0never',
  equals: true,
};

/** DNF that never evaluates to true. */
export function neverRunIf(): StitchRunIf {
  return [[NEVER_RUN_IF_CLAUSE]];
}

export function isNeverRunIf(runIf: StitchRunIf | StitchRunIfClause[] | undefined): boolean {
  const dnf = asRunIfDnf(runIf);
  return (
    dnf?.length === 1 &&
    dnf[0]!.length === 1 &&
    dnf[0]![0]!.variable === NEVER_RUN_IF_CLAUSE.variable
  );
}

/** Normalize legacy AND-list or DNF into DNF (`OR` of `AND` groups). */
export function asRunIfDnf(
  runIf: StitchRunIf | StitchRunIfClause[] | undefined,
): StitchRunIf | undefined {
  if (runIf == null || (Array.isArray(runIf) && runIf.length === 0)) {
    return undefined;
  }
  // Already DNF: first element is an array of clauses
  if (Array.isArray(runIf[0])) {
    return runIf as StitchRunIf;
  }
  // Legacy AND-list of clauses
  return [runIf as StitchRunIfClause[]];
}

/** Stable key so coalescing does not merge nodes with different gates. */
export function runIfKey(runIf: StitchRunIf | StitchRunIfClause[] | undefined): string {
  const dnf = asRunIfDnf(runIf);
  if (!dnf?.length) {
    return '';
  }
  return dnf
    .map(and =>
      and
        .map(c => `${c.variable}=${c.equals ? '1' : '0'}`)
        .sort()
        .join('&'),
    )
    .sort()
    .join('|');
}

/** AND of two DNF expressions (distribute). */
export function andRunIf(
  a: StitchRunIf | StitchRunIfClause[] | undefined,
  b: StitchRunIf | StitchRunIfClause[] | undefined,
): StitchRunIf | undefined {
  if (isNeverRunIf(a) || isNeverRunIf(b)) {
    return neverRunIf();
  }
  const left = asRunIfDnf(a);
  const right = asRunIfDnf(b);
  if (!left?.length) {
    return right;
  }
  if (!right?.length) {
    return left;
  }
  const out: StitchRunIf = [];
  for (const l of left) {
    for (const r of right) {
      const merged = andClauseLists(l, r);
      if (merged) {
        out.push(merged);
      }
    }
  }
  // Every AND-group contradicted → never, not ungated.
  if (!out.length) {
    return neverRunIf();
  }
  return simplifyRunIf(out);
}

/** OR of two DNF expressions. */
export function orRunIf(
  a: StitchRunIf | StitchRunIfClause[] | undefined,
  b: StitchRunIf | StitchRunIfClause[] | undefined,
): StitchRunIf | undefined {
  // Absent gate = always. always OR x = always.
  if (a == null || (Array.isArray(a) && a.length === 0)) {
    return undefined;
  }
  if (b == null || (Array.isArray(b) && b.length === 0)) {
    return undefined;
  }
  if (isNeverRunIf(a)) {
    return asRunIfDnf(b);
  }
  if (isNeverRunIf(b)) {
    return asRunIfDnf(a);
  }
  const left = asRunIfDnf(a) ?? [];
  const right = asRunIfDnf(b) ?? [];
  return simplifyRunIf([...left, ...right]);
}

/**
 * Negate a DNF gate: ¬(∨ᵢ ∧ⱼ cᵢⱼ). Used so a later mutation root slot for the
 * same response key runs only when earlier slots' gates were inactive.
 */
export function negateRunIf(dnf: StitchRunIf): StitchRunIf {
  if (isNeverRunIf(dnf)) {
    // ¬never = always
    return [];
  }
  if (!dnf.length) {
    // ¬always = never
    return neverRunIf();
  }
  // ¬(g1 ∨ g2 ∨ …) = ¬g1 ∧ ¬g2 ∧ …
  // ¬(c1 ∧ c2 ∧ …) = ¬c1 ∨ ¬c2 ∨ …
  let acc: StitchRunIf | undefined;
  for (const group of dnf) {
    if (!group.length) {
      // Empty AND-group is always-true inside the OR → whole DNF always → ¬ = never
      return neverRunIf();
    }
    const negGroup: StitchRunIf = group.map(c => [{ variable: c.variable, equals: !c.equals }]);
    acc = acc == null ? negGroup : andRunIf(acc, negGroup);
    if (acc == null || isNeverRunIf(acc)) {
      return neverRunIf();
    }
  }
  return acc ?? neverRunIf();
}

/** Stamp/merge: AND (nested @skip/@include stack). */
export function mergeRunIf(
  a: StitchRunIf | StitchRunIfClause[] | undefined,
  b: StitchRunIf | StitchRunIfClause[] | undefined,
): StitchRunIf | undefined {
  return andRunIf(a, b);
}

function andClauseLists(
  a: StitchRunIfClause[],
  b: StitchRunIfClause[],
): StitchRunIfClause[] | null {
  const byVar = new Map<string, boolean>();
  for (const c of [...a, ...b]) {
    const prev = byVar.get(c.variable);
    if (prev !== undefined && prev !== c.equals) {
      return null; // contradiction → this AND-group never runs
    }
    byVar.set(c.variable, c.equals);
  }
  return [...byVar.entries()].map(([variable, equals]) => ({
    variable,
    equals,
  }));
}

/**
 * Drop empty/duplicate groups; if any group is empty AND (always), whole expr
 * is always. If ($v=true) OR ($v=false) for same-only var, tautology → always.
 * An empty input DNF (no surviving AND-groups) is never, not ungated.
 */
export function simplifyRunIf(dnf: StitchRunIf | undefined): StitchRunIf | undefined {
  if (dnf == null) {
    return undefined;
  }
  if (!dnf.length) {
    return neverRunIf();
  }
  const uniq = new Map<string, StitchRunIfClause[]>();
  for (const and of dnf) {
    if (!and.length) {
      // Empty AND = always → whole OR is always
      return undefined;
    }
    const key = and
      .map(c => `${c.variable}=${c.equals ? '1' : '0'}`)
      .sort()
      .join('&');
    uniq.set(key, and);
  }
  const groups = [...uniq.values()];
  // Single-var complementary pairs: (v=1) OR (v=0) → always
  if (groups.length === 2) {
    const [a, b] = groups;
    if (
      a!.length === 1 &&
      b!.length === 1 &&
      a![0]!.variable === b![0]!.variable &&
      a![0]!.equals !== b![0]!.equals
    ) {
      return undefined;
    }
  }
  return groups;
}

/** True when any AND-group fully matches (missing runIf => always). */
export function evaluateRunIf(
  runIf: StitchRunIf | StitchRunIfClause[] | undefined,
  variableValues: Record<string, any> | undefined,
  variableDefaults?: Record<string, any>,
): boolean {
  const dnf = asRunIfDnf(runIf);
  if (!dnf?.length) {
    return true;
  }
  const vars = variableValues ?? {};
  for (const and of dnf) {
    let ok = true;
    for (const c of and) {
      const value = ensureVariableValue(vars, c.variable, variableDefaults);
      if ((value === true) !== c.equals) {
        ok = false;
        break;
      }
    }
    if (ok) {
      return true;
    }
  }
  return false;
}

/**
 * Stamp additional `runIf` clauses (AND) onto every executable node under `node`.
 * BatchFetch aliases inherit the same clauses (per-alias gates for batching).
 */
export function stampRunIf(node: PlanDraftNode, extra: StitchRunIfClause[]): PlanDraftNode {
  if (!extra.length) {
    return node;
  }
  const extraDnf: StitchRunIf = [extra];
  if (node.kind === 'Fetch') {
    return {
      ...node,
      runIf: mergeRunIf(node.runIf, extraDnf),
      continue: node.continue ? stampRunIf(node.continue, extra) : undefined,
    };
  }
  if (node.kind === 'BatchFetch') {
    return {
      ...node,
      runIf: mergeRunIf(node.runIf, extraDnf),
      continue: node.continue ? stampRunIf(node.continue, extra) : undefined,
      aliases: node.aliases.map(a => ({
        ...a,
        runIf: mergeRunIf(a.runIf, extraDnf),
      })),
    };
  }
  if (node.kind === 'Island') {
    return {
      ...node,
      runIf: mergeRunIf(node.runIf, extraDnf),
      continue: node.continue ? stampRunIf(node.continue, extra) : undefined,
    };
  }
  if (node.kind === 'Subscription') {
    return {
      ...node,
      continue: node.continue ? stampRunIf(node.continue, extra) : undefined,
    };
  }
  if (node.kind === 'Condition') {
    return {
      ...node,
      ifClause: node.ifClause ? stampRunIf(node.ifClause, extra) : undefined,
      elseClause: node.elseClause ? stampRunIf(node.elseClause, extra) : undefined,
    };
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    return {
      kind: node.kind,
      nodes: node.nodes.map(c => stampRunIf(c, extra)),
    };
  }
  return node;
}

/**
 * Replace Condition trees with `runIf` on nodes so both branches stay in the
 * node set (dependencies is variable-independent; off nodes no-op at execute).
 */
export function flattenConditionsToRunIf(
  node: PlanDraftNode,
  // Optional so one-arg callers and PlanTransform (node, planCtx) both typecheck.
  _planCtx?: unknown,
): PlanDraftNode {
  if (node.kind === 'Condition') {
    const parts: PlanDraftNode[] = [];
    if (node.ifClause) {
      parts.push(
        stampRunIf(flattenConditionsToRunIf(node.ifClause), [
          { variable: node.condition, equals: true },
        ]),
      );
    }
    if (node.elseClause) {
      parts.push(
        stampRunIf(flattenConditionsToRunIf(node.elseClause), [
          { variable: node.condition, equals: false },
        ]),
      );
    }
    if (!parts.length) {
      return EMPTY_PARALLEL;
    }
    if (parts.length === 1) {
      return parts[0]!;
    }
    return { kind: 'Parallel', nodes: parts };
  }
  if (
    node.kind === 'Island' ||
    node.kind === 'Subscription' ||
    ((node.kind === 'Fetch' || node.kind === 'BatchFetch') && node.continue)
  ) {
    return {
      ...node,
      continue: node.continue ? flattenConditionsToRunIf(node.continue) : undefined,
    };
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    return {
      kind: node.kind,
      nodes: node.nodes.map(flattenConditionsToRunIf),
    };
  }
  return node;
}
