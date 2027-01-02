import {
  getNamedType,
  isInterfaceType,
  isObjectType,
  Kind,
  parse,
  type GraphQLNamedType,
  type GraphQLOutputType,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import type { Metadata } from '../subgraphs/metadata.js';
import type { World } from '../subgraphs/world.js';
import { isWorse, NO_ERROR, type Problem } from './compare.js';

/**
 * Names the likely cause of a failure, from a reduced query. When the data is wrong, that is what
 * is special about the query, for example `data: alias named like a key + interface field`. A
 * reduced query keeps only what the failure needs, so this does not depend on types and fields.
 * When the data is right, the message says more, so the name is that message without the parts
 * that change.
 */
export function describeCause(
  world: World,
  reducedQuery: string,
  problems: readonly Problem[],
): string {
  const worst = problems.reduce((a, b) => (isWorse(b.kind, a.kind) ? b : a));
  switch (worst.kind) {
    case 'data':
      return `data: ${specialParts(world, reducedQuery).join(' + ') || 'plain fields'}`;
    case 'request':
      return `request: ${messagePattern(worst.actual)}`;
    case 'errors':
      return worst.actual === NO_ERROR
        ? `errors: missing ${messagePattern(worst.expected)}`
        : `errors: unexpected ${messagePattern(worst.actual)}`;
  }
}

/**
 * Whether a failure needs no cause of its own once `known` is there: everything that is special
 * about the known one is also in the other. This can hide a new fault behind an old one, but only
 * until the old one is fixed. Without it, the same few faults get new names every night.
 */
export function explains(known: string, cause: string): boolean {
  const parse = (name: string) => {
    const colon = name.indexOf(': ');
    return { kind: name.slice(0, colon), parts: name.slice(colon + 2).split(' + ') };
  };
  const a = parse(known);
  const b = parse(cause);
  return a.kind === b.kind && a.parts.every(part => b.parts.includes(part));
}

function messagePattern(message: string): string {
  return message
    .split(/[:\n]| at /)[0]!
    .replace(/[.,\s]+$/, '')
    .replace(/"[^"]*"/g, '"..."')
    .replace(/\w+\.\w+/g, 'Type.field')
    .replace(/\d+/g, 'N');
}

function specialParts(world: World, query: string): string[] {
  const { publicSchema: schema, metadata } = world;
  const parts = new Set<string>();

  const visitSelections = (
    selectionSets: readonly SelectionSetNode[],
    type: GraphQLNamedType,
    owners: ReadonlySet<string>,
    provided: ReadonlySet<string>,
  ) => {
    const fields = new Map<
      string,
      { selectionSets: SelectionSetNode[]; parent: GraphQLNamedType }
    >();
    const collect = (selectionSet: SelectionSetNode, parent: GraphQLNamedType) => {
      for (const selection of selectionSet.selections) {
        if (selection.directives?.length) {
          parts.add('condition');
        }
        if (selection.kind === Kind.INLINE_FRAGMENT) {
          const target = selection.typeCondition
            ? schema.getType(selection.typeCondition.name.value)!
            : parent;
          collect(selection.selectionSet, target);
        } else if (selection.kind === Kind.FIELD && selection.name.value === '__typename') {
          if (selection.alias) {
            parts.add('__typename with an alias');
          }
        } else if (selection.kind === Kind.FIELD) {
          const name = selection.name.value;
          const alias = selection.alias?.value;
          if (alias === '__typename') {
            parts.add('alias __typename');
          } else if (metadata.keyNames.includes(alias)) {
            parts.add('alias named like a key');
          } else if (metadata.requiredNames.includes(alias)) {
            parts.add('alias named like a @requires input');
          }
          const key = `${parent.name}.${name}`;
          if (fields.has(key)) {
            parts.add('field selected twice');
          }
          const entry = fields.get(key) ?? { selectionSets: [], parent };
          if (selection.selectionSet) {
            entry.selectionSets.push(selection.selectionSet);
          }
          fields.set(key, entry);
        }
      }
    };
    selectionSets.forEach(selectionSet => collect(selectionSet, type));

    for (const [key, { selectionSets: children, parent }] of fields) {
      const name = key.slice(parent.name.length + 1);
      if (!isObjectType(parent) && !isInterfaceType(parent)) {
        continue;
      }
      if (isInterfaceType(parent)) {
        parts.add('interface field');
      }
      const typename = isObjectType(parent)
        ? parent.name
        : schema.getPossibleTypes(parent)[0]!.name;
      if (metadata.requiredFields(typename, name).length) {
        parts.add('@requires');
      }
      let next = metadata.owners(typename, name);
      if (provided.has(name)) {
        parts.add('@provides');
        next = owners;
      } else if (owners.size && ![...owners].some(owner => next.has(owner))) {
        if (!sharesKey(metadata, typename, owners, next)) {
          parts.add('no shared key');
        }
        if ([...next].some(subgraph => metadata.keys(typename, subgraph).length > 1)) {
          parts.add('several keys');
        }
      } else if (owners.size) {
        next = new Set([...next].filter(owner => owners.has(owner)));
      }
      const fieldType: GraphQLOutputType = parent.getFields()[name]!.type;
      visitSelections(
        children,
        getNamedType(fieldType),
        next,
        metadata.providedFields(typename, name),
      );
    }
  };

  const operation = parse(query).definitions.find(
    (d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION,
  )!;
  visitSelections([operation.selectionSet], schema.getQueryType()!, new Set(), new Set());
  return [...parts].sort();
}

/** Whether an entity from one of the first subgraphs can be looked up in one of the others. */
function sharesKey(
  metadata: Metadata,
  typename: string,
  from: ReadonlySet<string>,
  to: ReadonlySet<string>,
): boolean {
  const keysIn = (subgraphs: ReadonlySet<string>) =>
    [...subgraphs].flatMap(name => metadata.keys(typename, name).map(key => key.join(' ')));
  const known = new Set(keysIn(from));
  return keysIn(to).some(key => known.has(key));
}
