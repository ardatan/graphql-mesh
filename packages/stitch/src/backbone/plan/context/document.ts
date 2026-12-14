import {
  getNullableType,
  isListType,
  Kind,
  visit,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionSetNode,
  type VariableDefinitionNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import {
  buildBatchedMergeDocument,
  getBatchedMergeEntry,
  inferMergeArgName,
} from '../../mergeEntry.js';
import type { QueryPlanBuildNode } from '../../types.js';
import { stampOperation, type PlanCtx } from '../resolveTo/deps.js';
import { filterVariableDefinitions } from '../selection/usedVariables.js';
import {
  addContextVariableDefinitions,
  applyContextArgsToSelectionSet,
  parseTypeString,
} from './selection.js';

function contextNodeSchema(subschema: Subschema): GraphQLSchema {
  return (subschema.transformedSchema ?? subschema.schema) as GraphQLSchema;
}

function collectSelectionVariableNames(selectionSet: SelectionSetNode): Set<string> {
  const used = new Set<string>();
  visit(selectionSet, {
    Variable(variable) {
      used.add(variable.name.value);
    },
  });
  return used;
}

function addClientVariableDefinitions(
  document: NonNullable<Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>['document']>,
  used: Set<string>,
  operation: OperationDefinitionNode,
): NonNullable<Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>['document']> {
  const clientDefs = filterVariableDefinitions(operation.variableDefinitions, used);
  if (!clientDefs?.length) {
    return document;
  }
  const op = document.definitions.find(definition => definition.kind === Kind.OPERATION_DEFINITION);
  if (!op || op.kind !== Kind.OPERATION_DEFINITION) {
    return document;
  }
  const existing = new Set((op.variableDefinitions ?? []).map(def => def.variable.name.value));
  const extra = clientDefs.filter(def => !existing.has(def.variable.name.value));
  if (!extra.length) {
    return document;
  }
  return {
    kind: Kind.DOCUMENT,
    definitions: document.definitions.map(definition => {
      if (definition.kind !== Kind.OPERATION_DEFINITION) {
        return definition;
      }
      return {
        ...definition,
        variableDefinitions: [...(definition.variableDefinitions ?? []), ...extra],
      };
    }),
  };
}

function clientVariableNames(
  operation: OperationDefinitionNode,
  used: Set<string>,
  mergeVariableName: string,
  contextNames: ReadonlySet<string>,
): string[] {
  const names: string[] = [];
  for (const def of operation.variableDefinitions ?? []) {
    const name = def.variable.name.value;
    if (!used.has(name) || name === mergeVariableName || contextNames.has(name)) {
      continue;
    }
    names.push(name);
  }
  return names;
}

/**
 * Build the contextual entity document and the names execute binds.
 * Selection is the node's unfiltered `selectionSet` after context-arg rewrite,
 * matching the document execute used to rebuild on every request.
 */
export function stampContextFetchDocument(
  node: Extract<QueryPlanBuildNode, { kind: 'FetchNode' }>,
  operation: OperationDefinitionNode,
): Extract<QueryPlanBuildNode, { kind: 'FetchNode' }> {
  const typeName = node.entityTypeName;
  const contextArguments = node.contextArguments;
  if (typeName == null || contextArguments == null || contextArguments.length === 0) {
    return node;
  }
  const schema = contextNodeSchema(node.subschema);
  const entry = getBatchedMergeEntry(node.subschema, typeName);
  const argName = entry != null ? inferMergeArgName(entry.argsFromKeys) : null;
  if (entry == null || argName == null) {
    return {
      ...node,
      document: undefined,
      variableNames: undefined,
      mergeVariableName: undefined,
      mergeFieldName: entry?.fieldName,
      mergeArgName: argName ?? undefined,
    };
  }

  const selectionWithArgs = applyContextArgsToSelectionSet(
    node.selectionSet,
    contextArguments,
    typeName,
  );
  const reservedVariableNames = new Set(
    (operation.variableDefinitions ?? []).map(def => def.variable.name.value),
  );
  const contextNames = new Set<string>();
  for (const contextArgument of contextArguments) {
    reservedVariableNames.add(contextArgument.variableName);
    contextNames.add(contextArgument.variableName);
  }

  const built = buildBatchedMergeDocument(
    schema,
    entry,
    [{ entityTypeName: typeName, selectionSet: selectionWithArgs }],
    operation.name,
    {
      ...operation,
      variableDefinitions: [
        ...(operation.variableDefinitions ?? []),
        ...contextArguments.map((contextArgument): VariableDefinitionNode => ({
          kind: Kind.VARIABLE_DEFINITION,
          variable: {
            kind: Kind.VARIABLE,
            name: { kind: Kind.NAME, value: contextArgument.variableName },
          },
          type: parseTypeString(contextArgument.type),
        })),
      ],
    },
  );
  if (built == null) {
    return {
      ...node,
      document: undefined,
      variableNames: undefined,
      mergeVariableName: undefined,
      mergeFieldName: entry.fieldName,
      mergeArgName: argName,
      reservedVariableNames,
    };
  }

  const used = collectSelectionVariableNames(selectionWithArgs);
  let document = addContextVariableDefinitions(built.document, contextArguments);
  document = addClientVariableDefinitions(document, used, operation);
  const mergeField = schema.getQueryType()?.getFields()[entry.fieldName];
  const mergeReturnsList = mergeField != null && isListType(getNullableType(mergeField.type));
  const mergeVariableName = built.mergeVariableName;

  return {
    ...node,
    document,
    variableNames: clientVariableNames(operation, used, mergeVariableName, contextNames),
    mergeVariableName,
    mergeFieldName: entry.fieldName,
    mergeArgName: argName,
    mergeReturnsList,
    contextCanAlias: contextArguments.every(
      contextArgument => !contextArgument.type.trim().endsWith('!'),
    ),
    groupVariableNames: [mergeVariableName, ...contextArguments.map(ca => ca.variableName)],
    reservedVariableNames,
  };
}

/** Stamp contextual Fetch documents after node selection is final. */
export function stampContextFetchDocuments(
  root: QueryPlanBuildNode,
  planCtx: PlanCtx,
): QueryPlanBuildNode {
  const operation = stampOperation(planCtx);
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return {
      kind: root.kind,
      nodes: root.nodes.map(node => stampContextFetchDocuments(node, planCtx)),
    };
  }
  if (root.kind === 'ConditionNode') {
    return {
      ...root,
      ifClause: root.ifClause ? stampContextFetchDocuments(root.ifClause, planCtx) : undefined,
      elseClause: root.elseClause
        ? stampContextFetchDocuments(root.elseClause, planCtx)
        : undefined,
    };
  }
  if (root.kind === 'IslandNode' || root.kind === 'SubscriptionNode') {
    return root.continue
      ? { ...root, continue: stampContextFetchDocuments(root.continue, planCtx) }
      : root;
  }
  if (root.kind === 'FetchNode') {
    const stamped =
      root.contextArguments?.length && root.entityTypeName
        ? stampContextFetchDocument(root, operation)
        : root;
    return stamped.continue
      ? { ...stamped, continue: stampContextFetchDocuments(stamped.continue, planCtx) }
      : stamped;
  }
  if (root.kind === 'BatchFetchNode' && root.continue) {
    return { ...root, continue: stampContextFetchDocuments(root.continue, planCtx) };
  }
  return root;
}
