import { Kind } from 'graphql';
import type { FragmentDefinitionNode, SelectionNode, SelectionSetNode } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { selectionHasContextArguments } from '../../../contextArguments.js';
import type { PathSegment, QueryPlanNode } from '../../../types.js';
import type { PlanCtx } from '../../resolveTo/deps.js';
import { ClientFields, type ClientField } from '../../selection/clientFields.js';
import { keySelectionSetsForSubschema } from '../dependsOnHelpers.js';
import { pathIsPrefix, pathsEqual } from '../paths.js';
import { dependentsOf, isEntityFetch, type EntityFetch } from './dependents.js';
import { either, sameNeed, type Need } from './need.js';

interface FetchedField {
  name: string;
  responseKey: string;
  typeName: string | undefined;
}

function fetchedFields(
  selections: readonly SelectionNode[],
  typeName: string | undefined,
  fragments: Record<string, FragmentDefinitionNode>,
  out: FetchedField[] = [],
): FetchedField[] {
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      out.push({
        name: selection.name.value,
        responseKey: selection.alias?.value ?? selection.name.value,
        typeName,
      });
      continue;
    }
    const fragment =
      selection.kind === Kind.FRAGMENT_SPREAD ? fragments[selection.name.value] : selection;
    if (fragment != null) {
      fetchedFields(
        fragment.selectionSet.selections,
        fragment.typeCondition?.name.value ?? typeName,
        fragments,
        out,
      );
    }
  }
  return out;
}

interface EntityLoad {
  entityTypeName?: string;
  selectionSet: SelectionSetNode;
  flattenPaths?: PathSegment[][];
}

/** One path that an entity fetch loads fields for. */
interface Part {
  /** Index of the batch alias, `0` for a single fetch. */
  alias: number;
  subschema: Subschema;
  entityTypeName: string | undefined;
  path: PathSegment[];
  selectionSet: SelectionSetNode;
  fields: readonly FetchedField[];
  /** When the client needs each field, in the order of `fields`. */
  clientNeeds: readonly Need[];
  /** When a fetch that waits for this part needs it. */
  dependentNeed: Need;
}

/** When one of `fields` is included. */
function anyOf(fields: readonly ClientField[]): Need {
  return fields.reduce<Need>(
    (need, { clauses }) => either(need, clauses ? [[...clauses]] : []),
    [],
  );
}

/**
 * When the client needs `field` on the objects at a path. Never for keys and `@requires`
 * fields that it did not select: only the fetches that wait for them need those.
 */
function clientNeedOf(
  field: FetchedField,
  entityTypeName: string | undefined,
  selected: readonly ClientField[],
  client: ClientFields,
): Need {
  if (field.name === '__typename') {
    // The fetch can be what tells the type of an interface or union object.
    return client.isAbstract(entityTypeName) ? anyOf(selected) : [];
  }
  const sameName = selected.filter(
    c => c.name === field.name && client.canApply(c.typeConditions, field.typeName),
  );
  // Without the same response key it is an alias of the planner, so any of them counts.
  const sameKey = sameName.filter(c => c.responseKey === field.responseKey);
  return anyOf(sameKey.length ? sameKey : sameName);
}

function partsOf(node: EntityFetch, client: ClientFields, fragments: PlanCtx['fragments']): Part[] {
  const loads: readonly EntityLoad[] = node.kind === 'BatchFetch' ? node.aliases : [node];
  return loads.flatMap(({ entityTypeName, selectionSet, flattenPaths }, alias) => {
    const fields = fetchedFields(selectionSet.selections, entityTypeName, fragments);
    return (flattenPaths ?? []).map((flattenPath): Part => {
      const path = flattenPath.filter(segment => typeof segment === 'string');
      const selected = client.at(path);
      return {
        alias,
        subschema: node.subschema,
        entityTypeName,
        path,
        selectionSet,
        fields,
        clientNeeds: fields.map(field => clientNeedOf(field, entityTypeName, selected, client)),
        dependentNeed: selected.length ? [] : 'always',
      };
    });
  });
}

function needOf(part: Part): Need {
  return part.clientNeeds.reduce(either, part.dependentNeed);
}

/**
 * When `later` needs what `earlier` loads, or `null` when it does not read any of it.
 * `laterParts` are all parts of the fetch that `later` belongs to.
 */
function needFrom(
  later: Part,
  laterParts: readonly Part[],
  earlier: Part,
  client: ClientFields,
  { stitchingInfo, fieldNodesByFieldOverlay }: PlanCtx,
): Need | null {
  let inputs: Set<string>;
  if (pathsEqual(earlier.path, later.path)) {
    if (
      later.entityTypeName != null &&
      !client.canApply([later.entityTypeName], earlier.entityTypeName)
    ) {
      return null;
    }
    inputs = new Set(earlier.fields.map(field => field.name));
    inputs.delete('__typename');
  } else if (pathIsPrefix(later.path, earlier.path)) {
    inputs = new Set([String(earlier.path[later.path.length])]);
  } else {
    return pathIsPrefix(earlier.path, later.path) ? needOf(later) : null;
  }
  if (client.isAbstract(earlier.entityTypeName)) {
    // It can also be what tells the type of the objects.
    return needOf(later);
  }
  const isInput = (selection: SelectionNode) =>
    selection.kind !== Kind.FIELD || inputs.has(selection.name.value);
  const keys =
    later.entityTypeName == null
      ? []
      : keySelectionSetsForSubschema(
          stitchingInfo.mergedTypes[later.entityTypeName],
          later.subschema,
        );
  if (keys.some(key => key.selections.some(isInput))) {
    return needOf(later);
  }
  // Only `@requires` fields are left. Fields that do not require these inputs do not count.
  const needOfRequiring = (part: Part): Need | null => {
    const needs: Need[] = [];
    part.fields.forEach(({ name, typeName = part.entityTypeName }, i) => {
      if (
        typeName != null &&
        (stitchingInfo.fieldNodesByField?.[typeName]?.[name]?.some(isInput) ||
          fieldNodesByFieldOverlay?.[typeName]?.[name]?.some(isInput))
      ) {
        needs.push(part.clientNeeds[i]!);
      }
    });
    return needs.length ? needs.reduce(either, part.dependentNeed) : null;
  };
  if (needOfRequiring(later) == null) {
    return null;
  }
  // An entity at several paths is sent once, so it needs its inputs at each of them.
  return laterParts.reduce<Need>((need, part) => either(need, needOfRequiring(part) ?? []), []);
}

export interface FetchNeed {
  need: Need;
  /** The same for each alias of a batch. */
  aliasNeeds: Need[];
}

/**
 * When each node is needed: when the client needs something it loads, or when a node that
 * waits for it does. Nodes other than entity fetches always run when their `runIf` allows it.
 */
export function fetchNeeds(nodes: readonly QueryPlanNode[], planCtx: PlanCtx): FetchNeed[] {
  const { schema, fragments, operation, stitchingInfo } = planCtx;
  const client = new ClientFields(schema, fragments, operation.selectionSet.selections);
  const parts = nodes.map(node => (isEntityFetch(node) ? partsOf(node, client, fragments) : null));
  if (client.incomplete) {
    return nodes.map(() => ({ need: 'always', aliasNeeds: [] }));
  }
  const needOfNode = (i: number): Need =>
    parts[i]?.map(needOf).reduce(either, []) ?? nodes[i]!.runIf ?? 'always';
  const { dependents, groupOf } = dependentsOf(nodes);
  // `@fromContext` can read from a fetch for any other object.
  const readsContext = parts.map(
    nodeParts =>
      nodeParts?.some(
        ({ subschema, entityTypeName, selectionSet }) =>
          entityTypeName != null &&
          selectionHasContextArguments(
            stitchingInfo,
            subschema,
            entityTypeName,
            selectionSet,
            planCtx,
          ),
      ) ?? false,
  );
  const addDependentNeeds = (producer: number): boolean => {
    let changed = false;
    for (const dependent of dependents[producer]!) {
      const members = groupOf(dependent);
      const laterParts = members.some(member => parts[member] == null || readsContext[member])
        ? []
        : members.flatMap(member => parts[member] ?? []);
      const pairs = parts[producer]!.map(earlier => {
        const needs = laterParts.map(later =>
          needFrom(later, laterParts, earlier, client, planCtx),
        );
        return needs.filter(need => need != null);
      });
      const isRelated = pairs.some(needs => needs.length);
      // A combined request also loads the fields of its excluded fetches.
      const groupNeed = members.length > 1 ? members.map(needOfNode).reduce(either, []) : undefined;
      parts[producer]!.forEach((earlier, i) => {
        const need = isRelated
          ? groupNeed != null && pairs[i]!.length
            ? either(earlier.dependentNeed, groupNeed)
            : pairs[i]!.reduce(either, earlier.dependentNeed)
          : either(earlier.dependentNeed, groupNeed ?? needOfNode(dependent));
        if (!sameNeed(need, earlier.dependentNeed)) {
          earlier.dependentNeed = need;
          changed = true;
        }
      });
    }
    return changed;
  };
  // Waits can still form a cycle here, so repeat until nothing changes.
  for (let changed = true; changed;) {
    changed = false;
    for (let i = nodes.length - 1; i >= 0; i--) {
      if (parts[i] && addDependentNeeds(i)) {
        changed = true;
      }
    }
  }
  return nodes.map((node, i) => ({
    need: needOfNode(i),
    aliasNeeds:
      node.kind === 'BatchFetch' && parts[i]
        ? Array.from(node.aliases.keys(), j =>
            parts[i]!.filter(part => part.alias === j)
              .map(needOf)
              .reduce(either, []),
          )
        : [],
  }));
}
