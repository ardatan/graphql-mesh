import type { FieldNode, GraphQLSchema, SelectionSetNode } from 'graphql';
import { andRunIf } from '../../../runIf.js';
import type { PathSegment, PlanDraftNode } from '../../../types.js';
import type { PlanCtx } from '../../resolveTo/deps.js';
import { responseNameOf } from '../conflicts.js';
import { withDirectives, type Gate } from './gates.js';
import {
  fieldsAtPath,
  nodeScope,
  type Guards,
  type ScopedField,
  type TypeScope,
} from './scopes.js';

export type Producer = {
  path: PathSegment[];
  selectionSet: SelectionSetNode;
  scope: TypeScope;
  gate: Gate;
};

type ResolveToWrite = {
  responseKey: string;
  clientFieldNode?: FieldNode;
  resultPath?: string;
  resultSelection?: string;
  resultType?: string;
  sourceSelectionSet?: string;
};

function addProducersAt(
  producers: Producer[],
  node: Guards,
  paths: PathSegment[][],
  selectionSet: SelectionSetNode,
  typeName: string | undefined,
  schema: GraphQLSchema,
  gate: Gate,
  write?: ResolveToWrite,
) {
  const reshaped =
    write?.resultPath || write?.resultSelection || write?.resultType || write?.sourceSelectionSet;
  const written = reshaped ? write?.clientFieldNode?.selectionSet : selectionSet;
  if (!written) {
    return;
  }
  const seen = new Set<string>();
  for (const path of paths) {
    const key = path.join('.');
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    producers.push({
      path: write ? [...path, write.responseKey] : path,
      selectionSet: written,
      scope: nodeScope(node, path.length, typeName, schema),
      gate,
    });
  }
}

function addProducers(
  node: PlanDraftNode,
  schema: GraphQLSchema,
  producers: Producer[],
  outer: Gate,
) {
  switch (node.kind) {
    case 'Sequence':
    case 'Parallel':
      for (const child of node.nodes) {
        addProducers(child, schema, producers, outer);
      }
      return;
    case 'Condition':
      if (node.ifClause) {
        const gate = andRunIf(outer, [{ variable: node.condition, equals: true }]);
        addProducers(node.ifClause, schema, producers, gate);
      }
      if (node.elseClause) {
        const gate = andRunIf(outer, [{ variable: node.condition, equals: false }]);
        addProducers(node.elseClause, schema, producers, gate);
      }
      return;
    case 'Fetch':
      if (node.flattenPaths?.length) {
        addProducersAt(
          producers,
          node,
          node.flattenPaths,
          node.selectionSet,
          node.resolveToWrite ? node.parentTypeName : node.entityTypeName,
          schema,
          andRunIf(outer, node.runIf),
          node.resolveToWrite,
        );
      } else if (!node.entityTypeName) {
        // A root fetch can omit flatten paths. Its nested selection lives on the root fields.
        const fields = node.rootFields?.length
          ? node.rootFields
          : node.rootField
            ? [node.rootField]
            : [];
        for (const field of fields) {
          if (field.selectionSet) {
            producers.push({
              path: [responseNameOf(field)],
              selectionSet: field.selectionSet,
              scope: new Map(),
              gate: withDirectives(andRunIf(outer, node.runIf), field.directives),
            });
          }
        }
      }
      break;
    case 'BatchFetch':
      for (const alias of node.aliases) {
        addProducersAt(
          producers,
          node,
          alias.flattenPaths,
          alias.selectionSet,
          alias.entityTypeName,
          schema,
          andRunIf(andRunIf(outer, node.runIf), alias.runIf),
          node.resolveToBatch,
        );
      }
      break;
  }
  if (node.continue) {
    addProducers(node.continue, schema, producers, outer);
  }
}

export function producersOf(root: PlanDraftNode, schema: GraphQLSchema): Producer[] {
  const producers: Producer[] = [];
  addProducers(root, schema, producers, undefined);
  return producers;
}

/** Fields that any producer selects on the object at `path`. */
export function producedFieldsAt(
  producers: Producer[],
  path: PathSegment[],
  planCtx: PlanCtx,
): ScopedField[] {
  const out: ScopedField[] = [];
  for (const { path: from, selectionSet, scope, gate } of producers) {
    if (from.length <= path.length && from.every((seg, i) => seg === path[i])) {
      out.push(...fieldsAtPath(selectionSet, from.length, path, scope, planCtx, gate));
    }
  }
  return out;
}
