import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  print,
  visit,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLNamedType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type InlineFragmentNode,
  type OperationDefinitionNode,
  type SelectionNode,
} from 'graphql';
import { getDefinedRootType } from '@graphql-tools/utils';
import type { NestedRootOperation } from '../../types.js';
import { responseKeyOf } from '../optimize/rootCoverage.js';
import { isSkipOrIncludeDirective } from '../selection/mergeFieldsOccupancy.js';
import { selectionSetOf } from '../selection/setBasics.js';
import type { Fragments } from './document.js';
import { nestedPathKey } from './missing.js';
import { mayBeQueryType, typesReachingQuery } from './schema.js';

/** Marks the `Query` objects in a result that still need the fields of one operation. */
const MARKER_PREFIX = '__mesh_nested_query_';

export interface NestedRootDraft extends Omit<NestedRootOperation, 'document' | 'order'> {
  selections: SelectionNode[];
  order: Set<string>;
}

function asInlineFragment(
  selection: Exclude<SelectionNode, FieldNode>,
  fragment: InlineFragmentNode | FragmentDefinitionNode,
  selections: readonly SelectionNode[],
): InlineFragmentNode {
  const directives =
    selection.kind === Kind.FRAGMENT_SPREAD && fragment.directives?.length
      ? [...fragment.directives, ...(selection.directives ?? [])]
      : selection.directives;
  return {
    kind: Kind.INLINE_FRAGMENT,
    typeCondition: fragment.typeCondition,
    directives,
    selectionSet: selectionSetOf(selections),
  };
}

function onType(type: GraphQLNamedType, selections: readonly SelectionNode[]): InlineFragmentNode {
  return {
    kind: Kind.INLINE_FRAGMENT,
    typeCondition: { kind: Kind.NAMED_TYPE, name: { kind: Kind.NAME, value: type.name } },
    selectionSet: selectionSetOf(selections),
  };
}

function unchanged(before: readonly SelectionNode[], after: readonly SelectionNode[]): boolean {
  return after.length === before.length && after.every((node, index) => node === before[index]);
}

const conditionsOf = (directives: readonly DirectiveNode[] | undefined): string[] =>
  directives?.filter(isSkipOrIncludeDirective).map(print) ?? [];

/** A marker prefix that no response key of the client operation starts with. */
function markerPrefix(operation: OperationDefinitionNode, fragments: Fragments): string {
  let prefix = MARKER_PREFIX;
  const keys: string[] = [];
  for (const node of [operation, ...Object.values(fragments)]) {
    visit(node, {
      Field: field => {
        keys.push(responseKeyOf(field));
      },
    });
  }
  while (keys.some(key => key.startsWith(prefix))) {
    prefix += '_';
  }
  return prefix;
}

interface Scope {
  path: readonly string[];
  types: readonly GraphQLOutputType[];
  /** Type conditions and `@skip` / `@include` above this selection. */
  conditions: readonly string[];
}

interface Moving {
  responseKeys: ReadonlySet<string>;
  selections: SelectionNode[];
  draft: NestedRootDraft;
}

/**
 * Moves the missing fields out of the operation. Each group of nested `Query`
 * positions with the same path and conditions becomes one root operation, and a
 * marker field shows in the result which positions need it.
 */
export function moveMissingFields(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Fragments,
  missing: ReadonlyMap<string, ReadonlySet<string>>,
): { selections: SelectionNode[]; drafts: NestedRootDraft[] } {
  const queryType = schema.getQueryType()!;
  const reaching = typesReachingQuery(schema);
  const prefix = markerPrefix(operation, fragments);
  const drafts = new Map<string, NestedRootDraft>();
  const orders = new Map<string, Set<string>>();

  const splitSelections = (
    selections: readonly SelectionNode[],
    parentType: GraphQLNamedType,
    scope: Scope,
    moving?: Moving,
  ): SelectionNode[] => {
    const kept: SelectionNode[] = [];
    for (const selection of selections) {
      if (selection.kind !== Kind.FIELD) {
        const fragment =
          selection.kind === Kind.FRAGMENT_SPREAD ? fragments[selection.name.value] : selection;
        const condition = fragment?.typeCondition?.name.value;
        const type = condition != null ? schema.getType(condition) : parentType;
        if (fragment == null || type == null) {
          kept.push(selection);
          continue;
        }
        const movingHere =
          moving != null && mayBeQueryType(schema, type)
            ? { ...moving, selections: [] }
            : undefined;
        const { selections: inner } = fragment.selectionSet;
        const keptHere = splitSelections(
          inner,
          type,
          {
            ...scope,
            conditions: [
              ...scope.conditions,
              ...(type === parentType ? [] : [type.name]),
              ...conditionsOf(selection.directives),
              ...(selection.kind === Kind.FRAGMENT_SPREAD ? conditionsOf(fragment.directives) : []),
            ],
          },
          movingHere,
        );
        if (movingHere?.selections.length) {
          moving!.selections.push(asInlineFragment(selection, fragment, movingHere.selections));
        }
        if (unchanged(inner, keptHere)) {
          kept.push(selection);
        } else if (keptHere.length) {
          kept.push(asInlineFragment(selection, fragment, keptHere));
        }
        continue;
      }
      const responseKey = responseKeyOf(selection);
      moving?.draft.order.add(responseKey);
      if (moving?.responseKeys.has(responseKey)) {
        moving.selections.push(selection);
        moving.draft.fields.add(selection);
        moving.draft.responseKeys.add(responseKey);
        if (parentType === queryType) {
          continue;
        }
        // Other members of this abstract type still read the field from here.
        const others = isAbstractType(parentType)
          ? schema.getPossibleTypes(parentType).filter(type => type !== queryType)
          : [];
        for (const other of others) {
          kept.push(onType(other, splitSelections([selection], other, scope)));
        }
        continue;
      }
      const field =
        isObjectType(parentType) || isInterfaceType(parentType)
          ? parentType.getFields()[selection.name.value]
          : undefined;
      const type = field != null ? getNamedType(field.type) : undefined;
      if (field == null || type == null || !selection.selectionSet || !reaching.has(type)) {
        kept.push(selection);
        continue;
      }
      const fieldScope: Scope = {
        path: [...scope.path, responseKey],
        types: [...scope.types, field.type],
        conditions: [...scope.conditions, ...conditionsOf(selection.directives)],
      };
      const { selections: inner } = selection.selectionSet;
      const responseKeys = mayBeQueryType(schema, type)
        ? missing.get(nestedPathKey(fieldScope.path))
        : undefined;
      if (responseKeys == null) {
        const keptHere = splitSelections(inner, type, fieldScope);
        kept.push(
          unchanged(inner, keptHere)
            ? selection
            : { ...selection, selectionSet: selectionSetOf(keptHere) },
        );
        continue;
      }
      const pathKey = nestedPathKey(fieldScope.path);
      const order = orders.get(pathKey) ?? new Set<string>();
      orders.set(pathKey, order);
      const draftKey = JSON.stringify([fieldScope.path, fieldScope.conditions]);
      const draft: NestedRootDraft = drafts.get(draftKey) ?? {
        path: fieldScope.path,
        types: fieldScope.types,
        marker: `${prefix}${drafts.size}`,
        responseKeys: new Set(),
        order,
        fields: new Set(),
        selections: [],
      };
      const moved: SelectionNode[] = [];
      const keptHere = splitSelections(inner, type, fieldScope, {
        responseKeys,
        selections: moved,
        draft,
      });
      if (moved.length) {
        drafts.set(draftKey, draft);
        draft.selections.push(...moved);
        const marker: FieldNode = {
          kind: Kind.FIELD,
          alias: { kind: Kind.NAME, value: draft.marker },
          name: { kind: Kind.NAME, value: '__typename' },
        };
        keptHere.push(type === queryType ? marker : onType(queryType, [marker]));
      }
      kept.push({ ...selection, selectionSet: selectionSetOf(keptHere) });
    }
    return kept;
  };

  const selections = splitSelections(
    operation.selectionSet.selections,
    getDefinedRootType(schema, operation.operation),
    { path: [], types: [], conditions: [] },
  );
  return { selections, drafts: [...drafts.values()] };
}
