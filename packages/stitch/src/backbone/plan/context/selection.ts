import {
  Kind,
  parseType,
  visit,
  type ArgumentNode,
  type DocumentNode,
  type SelectionSetNode,
  type TypeNode,
  type VariableDefinitionNode,
} from 'graphql';
import type { StitchContextArgument } from '../../types.js';

export function applyContextArgsToSelectionSet(
  selectionSet: SelectionSetNode,
  contextArguments: StitchContextArgument[],
  enclosingType?: string,
): SelectionSetNode {
  return {
    kind: Kind.SELECTION_SET,
    selections: selectionSet.selections.map(sel => {
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const on = sel.typeCondition?.name.value ?? enclosingType;
        return {
          ...sel,
          selectionSet: applyContextArgsToSelectionSet(sel.selectionSet, contextArguments, on),
        };
      }
      if (sel.kind !== Kind.FIELD) {
        return sel;
      }
      const fieldArgs: StitchContextArgument[] = [];
      for (const ca of contextArguments) {
        if (ca.fieldName !== sel.name.value) {
          continue;
        }
        if (
          ca.typeCondition != null &&
          enclosingType != null &&
          ca.typeCondition !== enclosingType
        ) {
          continue;
        }
        if (fieldArgs.some(existing => existing.argName === ca.argName)) {
          continue;
        }
        fieldArgs.push(ca);
      }
      if (!fieldArgs.length) {
        return sel;
      }
      const existingArgNames = new Set((sel.arguments ?? []).map(a => a.name.value));
      const extraArgs: ArgumentNode[] = [];
      for (const ca of fieldArgs) {
        if (existingArgNames.has(ca.argName)) {
          continue;
        }
        existingArgNames.add(ca.argName);
        extraArgs.push({
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: ca.argName },
          value: {
            kind: Kind.VARIABLE,
            name: { kind: Kind.NAME, value: ca.variableName },
          },
        });
      }
      if (!extraArgs.length) {
        return sel;
      }
      return {
        ...sel,
        arguments: [...(sel.arguments ?? []), ...extraArgs],
      };
    }),
  };
}

export function parseTypeString(typeStr: string): TypeNode {
  return parseType(typeStr);
}

export function addContextVariableDefinitions(
  document: DocumentNode,
  contextArguments: StitchContextArgument[],
): DocumentNode {
  const op = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION);
  if (!op || op.kind !== Kind.OPERATION_DEFINITION) {
    return document;
  }
  const used = new Set<string>();
  visit(document, {
    Variable(v) {
      used.add(v.name.value);
    },
  });
  const existing = new Set((op.variableDefinitions ?? []).map(v => v.variable.name.value));
  const extra: VariableDefinitionNode[] = contextArguments
    .filter(ca => used.has(ca.variableName) && !existing.has(ca.variableName))
    .map((ca): VariableDefinitionNode => ({
      kind: Kind.VARIABLE_DEFINITION,
      variable: {
        kind: Kind.VARIABLE,
        name: { kind: Kind.NAME, value: ca.variableName },
      },
      type: parseTypeString(ca.type),
    }));
  if (!extra.length) {
    return document;
  }
  return {
    kind: Kind.DOCUMENT,
    definitions: document.definitions.map(def => {
      if (def.kind !== Kind.OPERATION_DEFINITION) {
        return def;
      }
      return {
        ...def,
        variableDefinitions: [...(def.variableDefinitions ?? []), ...extra],
      };
    }),
  };
}
