import {
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  type FieldNode,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type SelectionNode,
} from 'graphql';
import type { QueryPlanVariableCoercers } from '../plan/variableCoercers.js';
import { evaluateRunIf } from '../runIf.js';
import type { StitchHydrateSelection, StitchRunIf } from '../types.js';

function fragmentApplies(
  schema: GraphQLSchema,
  typeConditionName: string | undefined,
  concreteType: GraphQLObjectType | GraphQLInterfaceType,
): boolean {
  if (typeConditionName == null) {
    return true;
  }
  const condition = schema.getType(typeConditionName);
  if (condition == null) {
    return false;
  }
  if (condition === concreteType) {
    return true;
  }
  if (isObjectType(concreteType)) {
    return isAbstractType(condition) && schema.isSubType(condition, concreteType);
  }
  return (
    isInterfaceType(condition) && concreteType.getInterfaces().some(i => i.name === condition.name)
  );
}

function mergeComposite(
  existing: StitchHydrateSelection,
  next: StitchHydrateSelection,
): StitchHydrateSelection {
  if (existing.children == null) {
    return next;
  }
  if (next.children == null) {
    return existing;
  }
  return {
    ...existing,
    children: [...existing.children, ...next.children],
  };
}

export function collectHydrateFields(
  execution: readonly StitchHydrateSelection[],
  concreteType: GraphQLObjectType | GraphQLInterfaceType,
  schema: GraphQLSchema,
  variableValues: { readonly [name: string]: unknown },
  variableCoercers: QueryPlanVariableCoercers | undefined,
  compositeOnly: boolean,
): StitchHydrateSelection[] {
  const into = new Map<string, StitchHydrateSelection>();
  const visited = new Set<string>();
  const walk = (selections: readonly StitchHydrateSelection[]): void => {
    for (const selection of selections) {
      if (!evaluateRunIf(selection.gate, variableValues, variableCoercers)) {
        continue;
      }
      if (selection.kind === 'fragment') {
        if (selection.fragName) {
          if (visited.has(selection.fragName)) {
            continue;
          }
          visited.add(selection.fragName);
        }
        if (!fragmentApplies(schema, selection.typeCondition, concreteType)) {
          continue;
        }
        const children = selection.children;
        if (children != null) {
          walk(children);
        }
        continue;
      }
      if (compositeOnly && !selection.composite) {
        continue;
      }
      const key = selection.responseKey ?? selection.fieldName ?? '';
      const existing = into.get(key);
      if (existing == null) {
        into.set(key, selection);
      } else if (compositeOnly) {
        into.set(key, mergeComposite(existing, selection));
      }
    }
  };
  walk(execution);
  return [...into.values()];
}

function directivesFromGate(gate: StitchRunIf | undefined): FieldNode['directives'] {
  const clauses = gate?.[0];
  if (!clauses?.length) {
    return undefined;
  }
  return clauses.map(clause => ({
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: clause.equals ? 'include' : 'skip' },
    arguments: [
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'if' },
        value: { kind: Kind.VARIABLE, name: { kind: Kind.NAME, value: clause.variable } },
      },
    ],
  }));
}

function selectionFromSelection(node: StitchHydrateSelection): SelectionNode | undefined {
  if (node.kind === 'fragment') {
    return {
      kind: Kind.INLINE_FRAGMENT,
      typeCondition: node.typeCondition
        ? { kind: Kind.NAMED_TYPE, name: { kind: Kind.NAME, value: node.typeCondition } }
        : undefined,
      directives: directivesFromGate(node.gate),
      selectionSet: {
        kind: Kind.SELECTION_SET,
        selections: (() => {
          const children = node.children;
          if (children == null || children.length === 0) {
            return [];
          }
          const out: SelectionNode[] = [];
          for (let i = 0; i < children.length; i++) {
            const sel = selectionFromSelection(children[i]!);
            if (sel != null) {
              out.push(sel);
            }
          }
          return out;
        })(),
      },
    };
  }
  if (node.fieldName == null) {
    return undefined;
  }
  const responseKey = node.responseKey ?? node.fieldName;
  return {
    kind: Kind.FIELD,
    name: { kind: Kind.NAME, value: node.fieldName },
    alias: responseKey !== node.fieldName ? { kind: Kind.NAME, value: responseKey } : undefined,
    arguments: node.arguments,
    directives: directivesFromGate(node.gate),
    selectionSet: node.children
      ? {
          kind: Kind.SELECTION_SET,
          selections: node.children
            .map(selectionFromSelection)
            .filter((sel): sel is SelectionNode => sel != null),
        }
      : undefined,
  };
}

/** Resolve-info FieldNode built from hydrate plan fields. */
export function fieldNodeFromHydrateSelection(selection: StitchHydrateSelection): FieldNode {
  const node = selectionFromSelection(selection);
  if (node?.kind === Kind.FIELD) {
    return node;
  }
  return {
    kind: Kind.FIELD,
    name: { kind: Kind.NAME, value: selection.fieldName ?? selection.responseKey ?? '' },
  };
}
