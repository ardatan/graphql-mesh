import {
  Kind,
  type ASTNode,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type OperationDefinitionNode,
  type VariableDefinitionNode,
} from 'graphql';
import type { PlanDraftNode, StitchContextAliasTemplate, StitchContextPart } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';

interface AliasRewriteSite {
  variables: Array<{ path: Array<string | number>; name: string }>;
  spreads: Array<{ path: Array<string | number>; name: string }>;
}

function collectRewriteSites(
  node: ASTNode,
  grouped: ReadonlySet<string>,
  fragments: ReadonlySet<string>,
): AliasRewriteSite {
  const variables: AliasRewriteSite['variables'] = [];
  const spreads: AliasRewriteSite['spreads'] = [];
  const walk = (current: unknown, path: Array<string | number>): void => {
    if (current == null || typeof current !== 'object') {
      return;
    }
    if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i++) {
        walk(current[i], path.concat(i));
      }
      return;
    }
    const record = current as Record<string, unknown> & {
      kind?: string;
      name?: { value?: string };
    };
    if (record.kind === Kind.VARIABLE && record.name?.value && grouped.has(record.name.value)) {
      variables.push({ path, name: record.name.value });
    }
    if (
      record.kind === Kind.FRAGMENT_SPREAD &&
      record.name?.value &&
      fragments.has(record.name.value)
    ) {
      spreads.push({ path, name: record.name.value });
    }
    for (const key of Object.keys(record)) {
      if (key === 'loc') {
        continue;
      }
      walk(record[key], path.concat(key));
    }
  };
  walk(node, []);
  return { variables, spreads };
}

export function compileContextAliasTemplate(
  document: DocumentNode,
  groupVariables: readonly string[],
): StitchContextAliasTemplate | null {
  let operation: OperationDefinitionNode | undefined;
  const fragments: FragmentDefinitionNode[] = [];
  for (const definition of document.definitions) {
    if (definition.kind === Kind.OPERATION_DEFINITION && !operation) {
      operation = definition;
    } else if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.push(definition);
    } else if (definition.kind !== Kind.OPERATION_DEFINITION) {
      return null;
    }
  }
  if (!operation || operation.directives?.length) {
    return null;
  }
  const grouped = new Set<string>();
  const sharedDefinitions: VariableDefinitionNode[] = [];
  const groupedDefinitions: VariableDefinitionNode[] = [];
  for (const definition of operation.variableDefinitions ?? []) {
    const name = definition.variable.name.value;
    if (groupVariables.includes(name)) {
      grouped.add(name);
      groupedDefinitions.push(definition);
    } else {
      sharedDefinitions.push(definition);
    }
  }
  if (!groupedDefinitions.length) {
    return null;
  }
  const fields: FieldNode[] = [];
  for (const selection of operation.selectionSet.selections) {
    if (selection.kind !== Kind.FIELD) {
      return null;
    }
    fields.push(selection);
  }
  const fragmentNames = new Set(fragments.map(fragment => fragment.name.value));
  const reservedVarNames = (operation.variableDefinitions ?? []).map(d => d.variable.name.value);
  return {
    operation,
    fragments,
    fields,
    responseKeys: fields.map(field => field.alias?.value ?? field.name.value),
    groupedDefinitions,
    sharedDefinitions,
    groupedVariables: [...grouped],
    reservedVarNames,
    fieldSites: fields.map(field => collectRewriteSites(field, grouped, fragmentNames)),
    fragmentSites: fragments.map(fragment => collectRewriteSites(fragment, grouped, fragmentNames)),
    groupedDefinitionSites: groupedDefinitions.map(definition =>
      collectRewriteSites(definition, grouped, fragmentNames),
    ),
  };
}

/** Parts of one context value share a request even when context values cannot. */
function stampContextPartTemplates(
  node: Extract<PlanDraftNode, { kind: 'Fetch' }>,
): Extract<PlanDraftNode, { kind: 'Fetch' }> {
  const { contextParts, groupVariableNames } = node;
  if (contextParts == null || groupVariableNames == null) {
    return node;
  }
  const parts: StitchContextPart[] = [];
  for (const part of contextParts.parts) {
    const template =
      part.document && compileContextAliasTemplate(part.document, groupVariableNames);
    if (!template) {
      return { ...node, contextParts: undefined };
    }
    parts.push({ ...part, contextAliasTemplate: template });
  }
  return { ...node, contextParts: { ...contextParts, parts } };
}

export function stampContextAliasTemplates(root: PlanDraftNode, _planCtx?: PlanCtx): PlanDraftNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return { kind: root.kind, nodes: root.nodes.map(node => stampContextAliasTemplates(node)) };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause ? stampContextAliasTemplates(root.ifClause) : undefined,
      elseClause: root.elseClause ? stampContextAliasTemplates(root.elseClause) : undefined,
    };
  }
  if (root.kind === 'Island' || root.kind === 'Subscription') {
    return root.continue ? { ...root, continue: stampContextAliasTemplates(root.continue) } : root;
  }
  if (root.kind === 'Fetch') {
    const stamped =
      root.document != null && root.groupVariableNames?.length && root.contextCanAlias
        ? {
            ...root,
            contextAliasTemplate:
              compileContextAliasTemplate(root.document, root.groupVariableNames) ?? undefined,
          }
        : root;
    const withParts = stampContextPartTemplates(stamped);
    return withParts.continue
      ? { ...withParts, continue: stampContextAliasTemplates(withParts.continue) }
      : withParts;
  }
  if (root.kind === 'BatchFetch' && root.continue) {
    return { ...root, continue: stampContextAliasTemplates(root.continue) };
  }
  return root;
}
