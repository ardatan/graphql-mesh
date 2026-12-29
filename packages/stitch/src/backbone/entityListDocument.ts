import {
  Kind,
  visit,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type OperationTypeNode,
  type VariableDefinitionNode,
} from 'graphql';
import { buildBatchedMergeDocument, type BatchedMergeEntry } from './mergeEntry.js';
import { fragmentsUsedBy } from './referencedFragments.js';
import type { StitchBatchAlias, StitchEntityList } from './types.js';

type ListDocument = {
  document: DocumentNode;
  /** Client variables the document declares, without the entity list variables. */
  variableNames: readonly string[];
};

function operationOf(document: DocumentNode): OperationDefinitionNode {
  return document.definitions[0] as OperationDefinitionNode;
}

/**
 * Build the document of a batch whose members need separate entity lists: one
 * operation with an aliased merge field and a variable per list. `listOf` gives
 * the list index of each member.
 */
export function buildEntityListDocument(
  schema: GraphQLSchema,
  entry: BatchedMergeEntry,
  members: readonly StitchBatchAlias[],
  listOf: readonly number[],
  clientOperation: OperationDefinitionNode,
  fragments?: Record<string, FragmentDefinitionNode>,
): (ListDocument & { aliases: StitchBatchAlias[]; entityLists: StitchEntityList[] }) | null {
  const reserved = new Set(
    (clientOperation.variableDefinitions ?? []).map(def => def.variable.name.value),
  );
  const aliases = [...members];
  const entityLists: StitchEntityList[] = [];
  const listDefs: VariableDefinitionNode[] = [];
  const clientDefs = new Map<string, VariableDefinitionNode>();
  const selections: FieldNode[] = [];
  for (let index = 0; index <= Math.max(...listOf); index++) {
    const aliasIndices = [...listOf.keys()].filter(i => listOf[i] === index);
    const built = buildBatchedMergeDocument(
      schema,
      entry,
      aliasIndices.map(i => members[i]!),
      clientOperation.name,
      clientOperation,
      fragments,
    );
    if (built == null) {
      return null;
    }
    const operation = operationOf(built.document);
    const field = operation.selectionSet.selections[0] as FieldNode;
    const mergeArg = field.arguments![0]!;
    let variableName = `${mergeArg.name.value}_${index}`;
    while (reserved.has(variableName)) {
      variableName = `_stitch_${variableName}`;
    }
    const variable = {
      kind: Kind.VARIABLE,
      name: { kind: Kind.NAME, value: variableName },
    } as const;
    for (const def of operation.variableDefinitions ?? []) {
      if (def.variable.name.value === built.mergeVariableName) {
        listDefs.push({ ...def, variable });
      } else {
        clientDefs.set(def.variable.name.value, def);
      }
    }
    const responseKey = `_e${index}`;
    selections.push({
      ...field,
      alias: { kind: Kind.NAME, value: responseKey },
      arguments: [{ ...mergeArg, value: variable }],
    });
    entityLists.push({ responseKey, variableName, aliasIndices });
    aliasIndices.forEach((aliasIndex, i) => {
      const fieldAliasRestore = built.fieldAliasRestores?.[i];
      aliases[aliasIndex] = {
        ...members[aliasIndex]!,
        representationsVariable: variableName,
        ...(fieldAliasRestore ? { fieldAliasRestore } : {}),
      };
    });
  }
  return {
    document: {
      kind: Kind.DOCUMENT,
      definitions: [
        {
          kind: Kind.OPERATION_DEFINITION,
          operation: 'query' as OperationTypeNode,
          name: clientOperation.name,
          variableDefinitions: [...listDefs, ...clientDefs.values()],
          selectionSet: { kind: Kind.SELECTION_SET, selections },
        },
      ],
    },
    variableNames: [...clientDefs.keys()],
    aliases,
    entityLists,
  };
}

/** A document per set of answered lists would be up to 2^n documents for n lists. */
const MAX_PARTIAL_DOCUMENTS = 32;

const partialDocuments = new WeakMap<DocumentNode, Map<string, ListDocument>>();

/**
 * The part of a joined document that serves `lists`. A list without entities is
 * left out, because a merge field can reject an empty key list or read it as
 * "return everything".
 */
export function pickEntityListDocument(
  document: DocumentNode,
  lists: readonly StitchEntityList[],
): ListDocument {
  let byLists = partialDocuments.get(document);
  if (byLists == null) {
    byLists = new Map();
    partialDocuments.set(document, byLists);
  }
  const cacheKey = lists.map(list => list.responseKey).join();
  let picked = byLists.get(cacheKey);
  if (picked == null) {
    const operation = operationOf(document);
    const responseKeys = new Set(lists.map(list => list.responseKey));
    const listVariables = new Set(lists.map(list => list.variableName));
    const selectionSet = {
      ...operation.selectionSet,
      selections: operation.selectionSet.selections.filter(
        selection =>
          selection.kind === Kind.FIELD &&
          selection.alias != null &&
          responseKeys.has(selection.alias.value),
      ),
    };
    const used = new Set<string>();
    visit(selectionSet, {
      Variable(variable) {
        used.add(variable.name.value);
      },
    });
    const kept = document.definitions.length > 1 ? fragmentsUsedBy(document, selectionSet) : null;
    for (const name of kept?.variables ?? []) {
      used.add(name);
    }
    picked = {
      document: {
        kind: Kind.DOCUMENT,
        definitions: [
          {
            ...operation,
            variableDefinitions: operation.variableDefinitions?.filter(def =>
              used.has(def.variable.name.value),
            ),
            selectionSet,
          },
          ...(kept?.fragments ?? []),
        ],
      },
      variableNames: [...used].filter(name => !listVariables.has(name)),
    };
    if (byLists.size >= MAX_PARTIAL_DOCUMENTS) {
      byLists.delete(byLists.keys().next().value!);
    }
    byLists.set(cacheKey, picked);
  }
  return picked;
}
