import {
  getNamedType,
  isObjectType,
  Kind,
  type FieldNode,
  type GraphQLNamedType,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { andRunIf, asRunIfDnf, neverRunIf, orRunIf, runIfKey } from '../../runIf.js';
import type { StitchRunIf, StitchRunIfClause } from '../../types.js';
import { skipIncludeGateFromDirectives } from '../local/nodeMetaMore.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { directivesFromRunIfClauses } from '../selection/runIfGates.js';
import { directivesGateKey, selectionSetOf } from '../selection/setBasics.js';
import { overwritesAliasAtOtherPath } from './aliasClash.js';
import { tryUnionEntityFetches } from './dependsOnCore.js';
import { fieldArgsKey, fieldResponseKey } from './fetchKeys.js';
import type { EntityFetchNode } from './nodeTypes.js';

/**
 * Joins fetches of one type that load entities under different `runIf`. The
 * `@skip`/`@include` move to the fields, so `price` and `site { owner @skip(if: $a) }` need
 * one request, not two.
 *
 * Fetches at different paths are only joined when their keys are always selected, because
 * the key at another path can be skipped too.
 */
export function joinGatedFetches(
  stitchingInfo: StitchingInfo,
  fetches: EntityFetchNode[],
  planCtx?: PlanCtx,
  keysAlwaysSelected?: (fetch: EntityFetchNode) => boolean,
): EntityFetchNode[] {
  if (fetches.length < 2) {
    return fetches;
  }
  const sameGate = fetches.every(fetch => runIfKey(fetch.runIf) === runIfKey(fetches[0]!.runIf));
  if (sameGate && !(planCtx && fetches.some(fetch => hasGateBelow(fetch.selectionSet)))) {
    return fetches;
  }
  const schema = planCtx?.schema;
  const type = schema?.getType(fetches[0]!.entityTypeName);
  const flat = (fetch: EntityFetchNode): EntityFetchNode =>
    schema && type
      ? { ...fetch, selectionSet: withoutSameTypeFragments(fetch.selectionSet, schema, type) }
      : fetch;
  const byPaths = new Map<string, EntityFetchNode[]>();
  for (const fetch of fetches) {
    const paths = new Set(fetch.flattenPaths.map(path => path.join('\0')));
    const key = [...paths].sort().join('/');
    byPaths.set(key, [...(byPaths.get(key) ?? []), fetch]);
  }
  const joined = [...byPaths.values()].flatMap(
    group => joinSamePaths(stitchingInfo, group, flat, planCtx != null) ?? group,
  );
  if (
    !planCtx ||
    !keysAlwaysSelected ||
    joined.length < 2 ||
    overwritesAliasAtOtherPath(joined, planCtx)
  ) {
    return joined;
  }
  if (joined.every(fetch => runIfKey(fetch.runIf) === runIfKey(joined[0]!.runIf))) {
    // Only when one fetch already selects everything the others select.
    const covering = joined.find(fetch =>
      joined.every(
        other =>
          other === fetch ||
          withoutRepeatedFields(flat(other).selectionSet, [
            flat(fetch).selectionSet,
          ]).selections.every(
            sel => sel.kind === Kind.FIELD && sel.name.value === '__typename' && !sel.alias,
          ),
      ),
    );
    if (!covering || tryUnionEntityFetches(stitchingInfo, joined)) {
      return joined;
    }
  }
  if (!joined.every(keysAlwaysSelected)) {
    return joined;
  }
  return joinSamePaths(stitchingInfo, joined, flat, true) ?? joined;
}

function hasGateBelow(selectionSet: SelectionSetNode): boolean {
  return selectionSet.selections.some(
    sel =>
      sel.directives?.some(d => d.name.value === 'skip' || d.name.value === 'include') ||
      (sel.kind !== Kind.FRAGMENT_SPREAD &&
        sel.selectionSet != null &&
        hasGateBelow(sel.selectionSet)),
  );
}

/** `addr { ... on Addr { lat } }` becomes `addr { lat }`. */
function withoutSameTypeFragments(
  selectionSet: SelectionSetNode,
  schema: GraphQLSchema,
  type: GraphQLNamedType,
): SelectionSetNode {
  if (!isObjectType(type)) {
    return selectionSet;
  }
  const fields = type.getFields();
  return selectionSetOf(
    selectionSet.selections.flatMap((sel): SelectionNode[] => {
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const on = sel.typeCondition?.name.value ?? type.name;
        return on === type.name && !sel.directives?.length
          ? [...withoutSameTypeFragments(sel.selectionSet, schema, type).selections]
          : [sel];
      }
      if (sel.kind !== Kind.FIELD || !sel.selectionSet) {
        return [sel];
      }
      const def = fields[sel.name.value];
      return def
        ? [
            {
              ...sel,
              selectionSet: withoutSameTypeFragments(
                sel.selectionSet,
                schema,
                getNamedType(def.type),
              ),
            },
          ]
        : [sel];
    }),
  );
}

function joinSamePaths(
  stitchingInfo: StitchingInfo,
  group: EntityFetchNode[],
  flat: (fetch: EntityFetchNode) => EntityFetchNode,
  moveGates: boolean,
): EntityFetchNode[] | null {
  if (group.length < 2) {
    return null;
  }
  if (
    moveGates &&
    group.every(fetch => runIfKey(fetch.runIf) === runIfKey(group[0]!.runIf)) &&
    tryUnionEntityFetches(stitchingInfo, group)
  ) {
    return null;
  }
  const fetches = group.map(flat);
  const runIf = fetches.map(fetch => fetch.runIf).reduce(orRunIf);
  const joined: EntityFetchNode[] = [];
  for (const fetch of fetches) {
    const others = fetches.filter(other => other !== fetch).map(other => other.selectionSet);
    const selectionSet =
      runIfKey(fetch.runIf) === runIfKey(runIf)
        ? fetch.selectionSet
        : selectionWithGate(fetch, others);
    if (!selectionSet) {
      return null;
    }
    joined.push({ ...fetch, selectionSet, runIf });
  }
  if (moveGates) {
    for (const fetch of joined) {
      const others = joined.filter(other => other !== fetch).map(other => other.selectionSet);
      fetch.selectionSet = withGateBelowSharedObjects(fetch.selectionSet, others);
    }
  }
  for (const fetch of joined) {
    const others = joined.filter(other => other !== fetch).map(other => other.selectionSet);
    fetch.selectionSet = withoutRepeatedFields(fetch.selectionSet, others);
  }
  const united = tryUnionEntityFetches(stitchingInfo, joined);
  return united && [united as EntityFetchNode];
}

function selectionWithGate(
  { selectionSet, runIf }: EntityFetchNode,
  others: SelectionSetNode[],
): SelectionSetNode | null {
  if (runIfKey(gateOfSelection(selectionSet)) === runIfKey(runIf)) {
    return selectionSet;
  }
  const gate = asRunIfDnf(runIf);
  if (!gate) {
    return selectionSet;
  }
  return gate.length === 1 ? addGate(selectionSet, gate[0]!, others) : null;
}

/** Puts the gate on the fields, below the objects that `others` select too. */
function addGate(
  selectionSet: SelectionSetNode,
  gate: StitchRunIfClause[],
  others: SelectionSetNode[],
): SelectionSetNode | null {
  const selections: SelectionNode[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind !== Kind.FIELD) {
      return null;
    }
    const own = skipIncludeGateFromDirectives(sel.directives);
    if ('omit' in own || sel.name.value === '__typename') {
      selections.push(sel);
      continue;
    }
    const missing = gate.filter(
      clause =>
        !own.clauses.some(
          other => other.variable === clause.variable && other.equals === clause.equals,
        ),
    );
    const same = sameFields(sel, others);
    if (!missing.length) {
      selections.push(sel);
    } else if (sel.selectionSet && same.length) {
      const below = addGate(
        sel.selectionSet,
        missing,
        same.flatMap(other => other.selectionSet ?? []),
      );
      if (!below) {
        return null;
      }
      selections.push({ ...sel, selectionSet: below });
    } else if (own.clauses.some(clause => missing.some(m => m.equals === clause.equals))) {
      // A directive cannot be repeated on one field.
      return null;
    } else {
      selections.push({
        ...sel,
        directives: [...(sel.directives ?? []), ...directivesFromRunIfClauses(missing)],
      });
    }
  }
  return selectionSetOf(selections);
}

function sameFields(field: FieldNode, selectionSets: readonly SelectionSetNode[]): FieldNode[] {
  return selectionSets
    .flatMap(({ selections }) => selections)
    .filter(
      (sel): sel is FieldNode =>
        sel.kind === Kind.FIELD &&
        fieldResponseKey(sel) === fieldResponseKey(field) &&
        sel.name.value === field.name.value &&
        fieldArgsKey(sel) === fieldArgsKey(field),
    );
}

/** `twin @include(if: $a) { name }` next to `twin { num }` becomes `twin { name @include(if: $a) }`. */
function withGateBelowSharedObjects(
  selectionSet: SelectionSetNode,
  others: readonly SelectionSetNode[],
): SelectionSetNode {
  return selectionSetOf(
    selectionSet.selections.map(sel => {
      if (sel.kind !== Kind.FIELD || !sel.selectionSet) {
        return sel;
      }
      const same = sameFields(sel, others).filter(other => !directivesGateKey(other.directives));
      if (!same.length) {
        return sel;
      }
      const below = same.flatMap(other => other.selectionSet ?? []);
      const own = skipIncludeGateFromDirectives(sel.directives);
      if ('omit' in own) {
        return sel;
      }
      if (!own.clauses.length) {
        return directivesGateKey(sel.directives)
          ? sel
          : { ...sel, selectionSet: withGateBelowSharedObjects(sel.selectionSet, below) };
      }
      const moved = addGate(sel.selectionSet, own.clauses, below);
      if (!moved) {
        return sel;
      }
      const directives = sel.directives?.filter(
        d => d.name.value !== 'skip' && d.name.value !== 'include',
      );
      return { ...sel, directives, selectionSet: withGateBelowSharedObjects(moved, below) };
    }),
  );
}

/** Leaves out fields that one of `others` selects always, or under the same gate. */
function withoutRepeatedFields(
  selectionSet: SelectionSetNode,
  others: readonly SelectionSetNode[],
): SelectionSetNode {
  return selectionSetOf(
    selectionSet.selections.flatMap(sel => {
      if (sel.kind !== Kind.FIELD || sel.name.value === '__typename') {
        return [sel];
      }
      const gate = directivesGateKey(sel.directives);
      const same = sameFields(sel, others).filter(other => {
        const otherGate = directivesGateKey(other.directives);
        return !otherGate || otherGate === gate;
      });
      if (!same.length) {
        return [sel];
      }
      if (!sel.selectionSet) {
        return [];
      }
      const below = withoutRepeatedFields(
        sel.selectionSet,
        same.flatMap(other => other.selectionSet ?? []),
      );
      return below.selections.length ? [{ ...sel, selectionSet: below }] : [];
    }),
  );
}

/** When the selection asks for anything besides `__typename`. Absent means always. */
function gateOfSelection(selectionSet: SelectionSetNode): StitchRunIf | undefined {
  let gate: StitchRunIf | undefined = neverRunIf();
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      return undefined;
    }
    if (sel.kind === Kind.FIELD && sel.name.value === '__typename') {
      continue;
    }
    const own = skipIncludeGateFromDirectives(sel.directives);
    if ('omit' in own) {
      continue;
    }
    gate = orRunIf(
      gate,
      andRunIf(
        own.clauses.length ? [own.clauses] : undefined,
        sel.selectionSet ? gateOfSelection(sel.selectionSet) : undefined,
      ),
    );
  }
  return gate;
}
