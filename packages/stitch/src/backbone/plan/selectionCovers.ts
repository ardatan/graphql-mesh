import type { FieldNode, SelectionSetNode } from 'graphql';
import type { VariableValues } from '@graphql-tools/utils';
import { coverageSelectionCovers } from '../execute/coverage.js';
import { compileCoverageSelection } from './selection/coverage.js';

/**
 * True when `source` covers every field `needed` asks for.
 * Compiles both selection sets, then compares the plan trees.
 */
export function selectionSetCovers(
  source: SelectionSetNode | undefined,
  needed: SelectionSetNode | undefined,
  variableValues?: VariableValues,
): boolean {
  if (needed == null || !needed.selections.length) {
    return true;
  }
  if (source == null) {
    return false;
  }
  return coverageSelectionCovers(
    compileCoverageSelection(source, true),
    compileCoverageSelection(needed, false),
    variableValues,
  );
}

/**
 * True when `source` covers every nested selection `needed` requests.
 * Root-field arguments stay ignored.
 */
export function fieldSelectionCovers(
  source: FieldNode | undefined,
  needed: FieldNode | undefined,
  variableValues?: VariableValues,
): boolean {
  if (needed?.selectionSet == null || !needed.selectionSet.selections.length) {
    return true;
  }
  return selectionSetCovers(source?.selectionSet, needed.selectionSet, variableValues);
}
