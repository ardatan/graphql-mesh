import { getCoercedVariableValues } from '@graphql-tools/delegate';
import type { VariableValues } from '@graphql-tools/utils';
import { evaluateRunIf } from '../runIf.js';
import type { StitchCoverageNode } from '../types.js';

type CoverageVariableValues = VariableValues | { readonly [name: string]: unknown };

type FieldTreeEntry = {
  argsSig: string;
  nested: StitchCoverageNode[] | null;
};

function included(
  node: StitchCoverageNode,
  variableValues: CoverageVariableValues | undefined,
): boolean {
  if (variableValues == null) {
    return true;
  }
  if (node.omit) {
    return false;
  }
  const coerced = getCoercedVariableValues(variableValues);
  return evaluateRunIf(node.gate, coerced ?? undefined);
}

function mergeEntry(map: Map<string, FieldTreeEntry[]>, key: string, entry: FieldTreeEntry): void {
  const list = map.get(key);
  if (!list) {
    map.set(key, [entry]);
    return;
  }
  const prior = list.find(item => item.argsSig === entry.argsSig);
  if (!prior) {
    list.push(entry);
    return;
  }
  if (entry.nested != null && prior.nested != null) {
    prior.nested = [...prior.nested, ...entry.nested];
  } else if (entry.nested != null) {
    prior.nested = entry.nested;
  }
}

function collectSource(
  nodes: readonly StitchCoverageNode[],
  variableValues: CoverageVariableValues | undefined,
): Map<string, FieldTreeEntry[]> | null {
  const map = new Map<string, FieldTreeEntry[]>();
  for (const node of nodes) {
    if (!included(node, variableValues)) {
      continue;
    }
    if (node.kind === 'field') {
      mergeEntry(map, node.responseKey ?? '', {
        argsSig: node.argsSig ?? '',
        nested: node.children ?? null,
      });
      continue;
    }
    if (node.kind === 'inline') {
      if (node.typed) {
        continue;
      }
      const children = node.children;
      if (children == null) {
        continue;
      }
      const inner = collectSource(children, variableValues);
      if (!inner) {
        return null;
      }
      for (const [key, entries] of inner) {
        for (const entry of entries) {
          mergeEntry(map, key, entry);
        }
      }
      continue;
    }
    return null;
  }
  return map;
}

/** True when the planned source tree covers the planned needed tree. */
export function coverageSelectionCovers(
  source: readonly StitchCoverageNode[] | undefined,
  needed: readonly StitchCoverageNode[] | undefined,
  variableValues?: CoverageVariableValues,
): boolean {
  if (needed == null || needed.length === 0) {
    return true;
  }
  if (source == null) {
    return false;
  }
  const have = collectSource(source, variableValues);
  if (!have) {
    return false;
  }
  for (const node of needed) {
    if (!included(node, variableValues)) {
      continue;
    }
    if (node.kind === 'field') {
      const entries = have.get(node.responseKey ?? '');
      if (!entries?.length) {
        return false;
      }
      const match = entries.find(entry => entry.argsSig === (node.argsSig ?? ''));
      if (!match) {
        return false;
      }
      if (node.children?.length) {
        if (!match.nested) {
          return false;
        }
        if (!coverageSelectionCovers(match.nested, node.children, variableValues)) {
          return false;
        }
      }
      continue;
    }
    if (node.kind === 'inline') {
      if (!coverageSelectionCovers(source, node.children, variableValues)) {
        return false;
      }
      continue;
    }
    return false;
  }
  return true;
}
