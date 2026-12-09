/**
 * Recursive planner entry points wired once by {@link wireNestedPlanners}.
 * Call sites go through this bag so entity and local modules do not import
 * each other (avoids the followUps ↔ islands ↔ continue cycle).
 *
 * Signatures match the planner exports; `any` keeps this module free of
 * importing those planners (which would recreate the cycle).
 */
export const nestedPlanners: {
  planMergedTypeFollowUps: (...args: any[]) => any;
  planLocalFieldIsland: (...args: any[]) => any;
  planLocalFieldIslands: (...args: any[]) => any;
} = {
  planMergedTypeFollowUps: () => {
    throw new Error('nestedPlanners.planMergedTypeFollowUps used before wireNestedPlanners()');
  },
  planLocalFieldIsland: () => {
    throw new Error('nestedPlanners.planLocalFieldIsland used before wireNestedPlanners()');
  },
  planLocalFieldIslands: () => {
    throw new Error('nestedPlanners.planLocalFieldIslands used before wireNestedPlanners()');
  },
};
