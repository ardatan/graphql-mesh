/** Same key Hive Gateway sets on request context with per-request active labels. */
export const OVERRIDE_LABELS_CONTEXT_KEY = Symbol.for('hive.gateway.overrideLabels');

/**
 * Aggressive (earliest-wave) fold only kicks in when the plan still has many
 * foldable entity nodes after the safe exact-dependsOn pass, because it can delay
 * a dependent. `combineIndependentFetches` covers plans of every size without that.
 * The 4-subgraph complex query and planning-large get earliest-wave coalesce.
 */
export const AGGRESSIVE_WAVE_FOLD_MIN_ENTITY_HOPS = 8;
