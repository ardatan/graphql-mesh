import { Kind, type FieldNode, type SelectionNode, type SelectionSetNode } from 'graphql';
import { andRunIf, neverRunIf, orRunIf } from '../../runIf.js';
import type { PlanDraftNode, StitchRunIf } from '../../types.js';
import { stripOwnSkipIncludeDirectives } from '../complete/runIfRoot.js';
import { skipIncludeGateFromDirectives } from '../local/nodeMetaMore.js';
import { directivesIdentity } from '../optimize/fetchKeys.js';
import { fieldNodeKey } from './fieldNodeKey.js';
import { mergeFieldNodes } from './mergeFieldNodes.js';
import { isSkipOrIncludeDirective } from './mergeFieldsOccupancy.js';
import { wrapSelectionsWithGateDirectives } from './mergeKeyInject.js';
import { directivesFromRunIfClauses } from './runIfGates.js';
import { selectionSetOf } from './setBasics.js';

/**
 * Same gate + field identity already wrapped: merge child selections into that
 * wrap instead of dropping the later occurrence (`{ id }` then `{ lang }`).
 * Returns true when a matching wrap was found (and updated in place).
 * Do not merge into a narrower type condition than `typeName` (e.g. Book wrap
 * must not absorb an interface-level Node.profile).
 */
export function mergeFieldIntoMatchingGatedWrap(
  available: SelectionNode[],
  field: FieldNode,
  typeName: string,
): boolean {
  const responseKey = field.alias?.value ?? field.name.value;
  const selGates = (field.directives ?? []).filter(isSkipOrIncludeDirective);
  const selGateId = directivesIdentity(selGates);
  const selKey = fieldNodeKey(field);
  const ungatedIncoming: FieldNode = {
    ...field,
    directives: (() => {
      const nonGates = (field.directives ?? []).filter(d => !isSkipOrIncludeDirective(d));
      return nonGates.length ? nonGates : undefined;
    })(),
  };
  for (let i = 0; i < available.length; i++) {
    const wrap = available[i]!;
    if (wrap.kind !== Kind.INLINE_FRAGMENT) {
      continue;
    }
    const wrapCond = wrap.typeCondition?.name.value;
    if (wrapCond != null && wrapCond !== typeName) {
      continue;
    }
    const wrapGates = (wrap.directives ?? []).filter(isSkipOrIncludeDirective);
    if (directivesIdentity(wrapGates) !== selGateId) {
      continue;
    }
    const nested = [...wrap.selectionSet.selections];
    for (let j = 0; j < nested.length; j++) {
      const n = nested[j]!;
      if (
        n.kind !== Kind.FIELD ||
        (n.alias?.value ?? n.name.value) !== responseKey ||
        fieldNodeKey(n) !== selKey
      ) {
        continue;
      }
      // Nested field may still carry its own @include/@skip (e.g. Book@$a {
      // profile@$b { id } }). Merging incoming@$a { lang } into that profile
      // would AND $b onto lang — skip when $a && !$b. Only merge when the
      // nested field has no extra gate, or the same gate as the incoming field.
      const nestedGates = (n.directives ?? []).filter(isSkipOrIncludeDirective);
      if (nestedGates.length && directivesIdentity(nestedGates) !== selGateId) {
        continue;
      }
      nested[j] = mergeFieldNodes(n, ungatedIncoming);
      available[i] = {
        ...wrap,
        selectionSet: selectionSetOf(nested),
      };
      return true;
    }
  }
  return false;
}

/**
 * Apply a single-AND-group occurrence `runIf` onto nested selections as gated
 * inline fragments (leaf / empty / multi-group gates stay unchanged). Shared by
 * Island, Fetch, and BatchFetch coalesce merges.
 */
export function fieldNodeWithRunIfOccurrenceGates(
  fn: FieldNode,
  runIf: StitchRunIf | undefined,
): FieldNode {
  if (!fn.selectionSet || !runIf?.length || runIf.length !== 1) {
    return fn;
  }
  const dirs = directivesFromRunIfClauses(runIf[0]!);
  if (!dirs.length) {
    return fn;
  }
  return {
    ...fn,
    selectionSet: wrapSelectionsWithGateDirectives(fn.selectionSet.selections, dirs),
  };
}

/**
 * Re-attach a single-AND-group Island `runIf` onto nested selections as gated
 * inline fragments before coalesce merge (keeps OR on the Island for the
 * shared resolver call).
 */
export function fieldNodeWithOccurrenceRunIfGates(
  island: Extract<PlanDraftNode, { kind: 'Island' }>,
): FieldNode {
  return fieldNodeWithRunIfOccurrenceGates(island.fieldNode, island.runIf);
}

/**
 * Root occurrence: strip own skip/include from the field, stamp them onto
 * nested selections so `update { a }` under `$a` and `update { b }` under `$b`
 * keep gated subfields after merge.
 */
export function rootOccurrenceForMerge(occ: FieldNode): FieldNode {
  const cleaned = stripOwnSkipIncludeDirectives(occ);
  const gate = skipIncludeGateFromDirectives(occ.directives);
  if ('omit' in gate || !gate.clauses.length || !cleaned.selectionSet) {
    return cleaned;
  }
  const dirs = directivesFromRunIfClauses(gate.clauses);
  if (!dirs.length) {
    return cleaned;
  }
  return {
    ...cleaned,
    selectionSet: wrapSelectionsWithGateDirectives(cleaned.selectionSet.selections, dirs),
  };
}

/**
 * OR of skip/include gates across `originals` that contribute fields in
 * `selectionSet`. Ungated field → always run (`undefined`). Used so foreign
 * entity Fetches after restamp (multi-gate leave ungated) still skip when
 * every gate is false.
 */
export function runIfForRestampedForeignFetch(
  selectionSet: SelectionSetNode,
  originals: readonly FieldNode[],
  /**
   * `@skip`/`@include` gates below `field`, for a field the source has only in part. In
   * `addr { zip town @skip(if: $a) }` the fetch for `town` is not needed when `$a` is true.
   * Gets every occurrence of the field too, because each can select other sub-fields.
   */
  runIfBelow?: (
    field: FieldNode,
    original: FieldNode,
    originals: readonly FieldNode[],
  ) => StitchRunIf | undefined,
): StitchRunIf | undefined {
  const byKey = new Map<string, FieldNode[]>();
  for (const f of originals) {
    const k = f.alias?.value ?? f.name.value;
    const list = byKey.get(k);
    if (list) {
      list.push(f);
    } else {
      byKey.set(k, [f]);
    }
  }
  let fetchDnf: StitchRunIf | undefined;
  let sawGated = false;
  let sawOmitted = false;
  for (const sel of selectionSet.selections) {
    if (sel.kind !== Kind.FIELD || sel.name.value === '__typename') {
      continue;
    }
    const k = sel.alias?.value ?? sel.name.value;
    const origs = byKey.get(k);
    if (!origs?.length) {
      // Selection without gated originals — must always fetch.
      return undefined;
    }
    let fieldDnf: StitchRunIf | undefined;
    let any = false;
    for (const o of origs) {
      const gate = skipIncludeGateFromDirectives(o.directives);
      if ('omit' in gate) {
        sawOmitted = true;
        continue;
      }
      const group = andRunIf(
        gate.clauses.length ? [gate.clauses] : undefined,
        runIfBelow?.(sel, o, origs),
      );
      if (!group?.length) {
        return undefined;
      }
      fieldDnf = !any ? group : orRunIf(fieldDnf, group);
      any = true;
    }
    if (!any) {
      continue;
    }
    fetchDnf = !sawGated ? fieldDnf : orRunIf(fetchDnf, fieldDnf);
    sawGated = true;
  }
  if (sawGated) {
    return fetchDnf;
  }
  return sawOmitted ? neverRunIf() : undefined;
}
