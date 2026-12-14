import { Kind, print, type FieldNode, type SelectionSetNode } from 'graphql';
import type { StitchCoverageNode, StitchRunIf } from '../../types.js';
import { isUnconditionallyOmittedByDirectives } from '../local/nodeMeta.js';
import { skipIncludeGateFromDirectives } from '../local/nodeMetaMore.js';

function gateOf(directives: FieldNode['directives']): { gate?: StitchRunIf; omit?: boolean } {
  const omit = isUnconditionallyOmittedByDirectives(directives) || undefined;
  const gate = skipIncludeGateFromDirectives(directives);
  if ('omit' in gate) {
    return { omit: true };
  }
  return {
    omit,
    gate: gate.clauses.length ? [gate.clauses] : undefined,
  };
}

function argsSig(field: FieldNode): string {
  if (!field.arguments?.length) {
    return '';
  }
  return print({
    kind: Kind.FIELD,
    name: field.name,
    arguments: field.arguments,
  } as FieldNode);
}

/**
 * Compile a selection set into a coverage tree. `source` trees drop fields that
 * appear only under a typed inline fragment, matching the previous runtime walk.
 */
export function compileCoverageSelection(
  selectionSet: SelectionSetNode | undefined,
  source: boolean,
): StitchCoverageNode[] {
  if (selectionSet == null) {
    return [];
  }
  const out: StitchCoverageNode[] = [];
  for (const sel of selectionSet.selections) {
    const gate = gateOf(sel.directives);
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      out.push({
        kind: 'field',
        ...gate,
        responseKey: sel.alias?.value ?? sel.name.value,
        argsSig: argsSig(sel),
        children: sel.selectionSet ? compileCoverageSelection(sel.selectionSet, source) : undefined,
      });
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      out.push({
        kind: 'inline',
        ...gate,
        typed: source && sel.typeCondition != null ? true : undefined,
        children: compileCoverageSelection(sel.selectionSet, source),
      });
      continue;
    }
    out.push({
      kind: 'spread',
      ...gate,
    });
  }
  return out;
}

export function compileFieldCoverage(
  field: FieldNode | undefined,
  source: boolean,
): StitchCoverageNode[] | undefined {
  if (field?.selectionSet == null) {
    return undefined;
  }
  return compileCoverageSelection(field.selectionSet, source);
}
