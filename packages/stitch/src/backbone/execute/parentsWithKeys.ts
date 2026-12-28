import type { SelectionSetNode } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { getStitchingInfo } from '../../getStitchingInfo.js';
import type { BackboneExecutionContext, PathSegment, StitchLeafKeyNode } from '../types.js';
import { collectEntitiesAtPathWithPaths } from './entitiesAtPath.js';
import { emitSatisfiabilityIfUnresolvable } from './errors.js';
import { classifyParentMergeKeys } from './mergeKeys.js';

interface KeyedFetch {
  entityTypeName?: string;
  selectionSet?: SelectionSetNode;
  flattenPaths?: PathSegment[][];
  leafKeySelection?: StitchLeafKeyNode[];
  mergeKeyNames?: readonly string[];
}

/**
 * Leave out entities without a value for every key field. A subgraph can fail the whole request
 * for one representation without a key, and with it the other entities of a batch.
 *
 * An entity can lack its key without being needed: `related @include(if: $a) { id }` has none when
 * `$a` is false, and then nothing below it is asked for either. `execute` reports a recorded error
 * only for a field that the client gets, so a missing key is recorded there, as for a single fetch.
 * The direct executor returns every recorded error, so it skips the entity without one.
 */
export function parentsWithKeys(
  ctx: BackboneExecutionContext,
  subschema: Subschema,
  fetch: KeyedFetch,
  parents: Array<Record<string, any>>,
): Array<Record<string, any>> {
  const { entityTypeName, selectionSet, mergeKeyNames } = fetch;
  if (!mergeKeyNames?.length || !entityTypeName || !selectionSet) {
    return parents;
  }
  const mergedTypeInfo = getStitchingInfo(ctx.schema)?.mergedTypes[entityTypeName];
  if (!mergedTypeInfo) {
    return parents;
  }
  return parents.filter(parent => {
    const state = classifyParentMergeKeys(parent, mergeKeyNames);
    if (state === 'missing' && !ctx.wireFinalResult) {
      emitSatisfiabilityIfUnresolvable(
        ctx,
        parent,
        subschema,
        entityTypeName,
        selectionSet,
        gatewayPathOf(ctx, parent, fetch.flattenPaths ?? []),
        mergedTypeInfo,
        fetch.leafKeySelection,
        mergeKeyNames,
      );
    }
    return state === 'ok';
  });
}

function gatewayPathOf(
  ctx: BackboneExecutionContext,
  parent: Record<string, any>,
  flattenPaths: PathSegment[][],
): PathSegment[] {
  for (const path of flattenPaths) {
    const located = collectEntitiesAtPathWithPaths(ctx.data, path).find(l => l.entity === parent);
    if (located) {
      return located.gatewayPath;
    }
  }
  return flattenPaths[0] ?? [];
}
