import { Kind, type DocumentNode, type FieldNode, type FragmentDefinitionNode } from 'graphql';
import type { StitchContextAliasTemplate } from '../types.js';
import { aliasedGroupVarName } from './contextBatch.js';

export type ContextAliasedDocument = {
  document: DocumentNode;
  responseKeys: string[];
  groupedVariables: Set<string>;
  reservedVarNames: Set<string>;
};

function setAtPath(root: unknown, path: readonly (string | number)[], value: unknown): unknown {
  if (path.length === 0) {
    return value;
  }
  const [head, ...rest] = path;
  if (Array.isArray(root)) {
    const copy = root.slice();
    copy[head as number] = setAtPath(copy[head as number], rest, value);
    return copy;
  }
  const record = root as Record<string, unknown>;
  return {
    ...record,
    [head as string]: setAtPath(record[head as string], rest, value),
  };
}

function fillNode<T>(
  node: T,
  site: StitchContextAliasTemplate['fieldSites'][number],
  group: number,
  reserved: ReadonlySet<string>,
): T {
  let next: unknown = node;
  for (const variable of site.variables) {
    const current = variable.path.reduce<unknown>(
      (cursor, key) => (cursor as Record<string | number, unknown>)[key],
      next,
    ) as { name: { value: string } };
    next = setAtPath(next, variable.path, {
      ...current,
      name: { ...current.name, value: aliasedGroupVarName(variable.name, group, reserved) },
    });
  }
  for (const spread of site.spreads) {
    const current = spread.path.reduce<unknown>(
      (cursor, key) => (cursor as Record<string | number, unknown>)[key],
      next,
    ) as { name: { value: string } };
    next = setAtPath(next, spread.path, {
      ...current,
      name: { ...current.name, value: `${spread.name}_${group}` },
    });
  }
  return next as T;
}

/** Expand a plan-time alias template for the runtime group count. */
export function fillContextAliasedDocument(
  template: StitchContextAliasTemplate,
  groups: number,
): ContextAliasedDocument {
  const reserved = new Set(template.reservedVarNames);
  const variableDefinitions = [...template.sharedDefinitions];
  const selections: FieldNode[] = [];
  const groupFragments: FragmentDefinitionNode[] = [];
  for (let group = 0; group < groups; group++) {
    variableDefinitions.push(
      ...template.groupedDefinitions.map((definition, index) =>
        fillNode(definition, template.groupedDefinitionSites[index]!, group, reserved),
      ),
    );
    template.fields.forEach((field, index) => {
      const renamed = fillNode(field, template.fieldSites[index]!, group, reserved);
      selections.push({
        ...renamed,
        alias: { kind: Kind.NAME, value: `${template.responseKeys[index]!}_${group}` },
      });
    });
    template.fragments.forEach((fragment, index) => {
      const renamed = fillNode(fragment, template.fragmentSites[index]!, group, reserved);
      groupFragments.push({
        ...renamed,
        name: { ...renamed.name, value: `${fragment.name.value}_${group}` },
      });
    });
  }
  return {
    document: {
      kind: Kind.DOCUMENT,
      definitions: [
        {
          ...template.operation,
          variableDefinitions,
          selectionSet: { ...template.operation.selectionSet, selections },
        },
        ...groupFragments,
      ],
    },
    responseKeys: template.responseKeys,
    groupedVariables: new Set(template.groupedVariables),
    reservedVarNames: reserved,
  };
}
