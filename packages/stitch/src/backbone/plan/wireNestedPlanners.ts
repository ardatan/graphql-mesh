import { planMergedTypeFollowUps } from './entity/followUps.js';
import { planLocalFieldIsland } from './local/island.js';
import { planLocalFieldIslands } from './local/islands.js';
import { nestedPlanners } from './nestedPlanners.js';

let wired = false;

/** Bind recursive planners after their modules load (breaks import cycles). */
export function wireNestedPlanners(): void {
  if (wired) {
    return;
  }
  nestedPlanners.planMergedTypeFollowUps = planMergedTypeFollowUps;
  nestedPlanners.planLocalFieldIsland = planLocalFieldIsland;
  nestedPlanners.planLocalFieldIslands = planLocalFieldIslands;
  wired = true;
}

wireNestedPlanners();
