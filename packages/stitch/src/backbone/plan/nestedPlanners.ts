import type { planMergedTypeFollowUps } from './entity/followUps.js';
import type { planLocalFieldIsland } from './local/island.js';
import type { planLocalFieldIslands } from './local/islands.js';

/**
 * Recursive planner entry points wired once by {@link wireNestedPlanners}.
 * Call sites go through this bag so entity and local modules do not import
 * each other (avoids the followUps <-> islands <-> continue cycle).
 *
 * Type-only imports keep signatures checked without a runtime import cycle.
 */
export const nestedPlanners: {
  planMergedTypeFollowUps: typeof planMergedTypeFollowUps;
  planLocalFieldIsland: typeof planLocalFieldIsland;
  planLocalFieldIslands: typeof planLocalFieldIslands;
} = {
  planMergedTypeFollowUps: (() => {
    throw new Error('nestedPlanners.planMergedTypeFollowUps used before wireNestedPlanners()');
  }) as typeof planMergedTypeFollowUps,
  planLocalFieldIsland: (() => {
    throw new Error('nestedPlanners.planLocalFieldIsland used before wireNestedPlanners()');
  }) as typeof planLocalFieldIsland,
  planLocalFieldIslands: (() => {
    throw new Error('nestedPlanners.planLocalFieldIslands used before wireNestedPlanners()');
  }) as typeof planLocalFieldIslands,
};
