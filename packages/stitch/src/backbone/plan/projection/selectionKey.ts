import type { SelectionSetNode } from 'graphql';
import { selectionSetKey } from '../optimize/fetchKeys.js';

/**
 * Selection-set identity for nested plan cache keys.
 * Includes field args, directives, and selection-set boundaries so gated vs
 * ungated (and nested vs flat) selections cannot collide.
 */
export function selectionCacheKey(selectionSet: SelectionSetNode): string {
  return selectionSetKey(selectionSet);
}
