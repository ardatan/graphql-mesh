import {
  getNamedType,
  isAbstractType,
  isObjectType,
  Kind,
  type DirectiveNode,
  type FieldNode,
  type GraphQLObjectType,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { entityFetchRequestSelection } from '../../preparePlanDocuments.js';
import { isMarkedPlannerStitchKeyInject } from '../../stitchKeyAlias.js';
import type { PathSegment, QueryPlanNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { fieldNodeKey } from '../selection/fieldNodeKey.js';
import { directivesGateKey } from '../selection/setBasics.js';

export type FetchNode = Extract<QueryPlanNode, { kind: 'Fetch' }>;

/** A query root field one subgraph returns, with the ids that complete it. */
export type RootProducer = {
  id?: string;
  completesIds?: readonly string[];
  subschema: Subschema;
  field: FieldNode;
};

/** A selection set and every directive an object must satisfy to have it. */
export type GatedSelection = { selectionSet: SelectionSetNode; gates: readonly string[] };
type GatedField = { field: FieldNode; gates: readonly string[] };

const NO_GATES: readonly string[] = [];
const SKIP_INCLUDE_GATE = /^(?:skip|include):/;

export function responseKeyOf(field: FieldNode): string {
  return field.alias?.value ?? field.name.value;
}

function addGates(
  gates: readonly string[],
  directives: readonly DirectiveNode[] | undefined,
): readonly string[] {
  return directives?.length ? [...gates, ...directives.map(d => directivesGateKey([d]))] : gates;
}

function conditionMatches(
  schema: GraphQLSchema,
  condition: string | undefined,
  type: GraphQLObjectType,
): boolean {
  if (condition == null || condition === type.name) {
    return true;
  }
  const conditionType = schema.getType(condition);
  return isAbstractType(conditionType) && schema.isSubType(conditionType, type);
}

/** Fields selected on `type`, or null when a fragment cannot be resolved here. */
export function fieldsOnType(
  schema: GraphQLSchema,
  selections: readonly GatedSelection[],
  type: GraphQLObjectType,
): GatedField[] | null {
  const fields: GatedField[] = [];
  const visit = ({ selectionSet, gates }: GatedSelection): boolean =>
    selectionSet.selections.every(sel => {
      if (sel.kind === Kind.FIELD) {
        fields.push({ field: sel, gates: addGates(gates, sel.directives) });
        return true;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        return false;
      }
      const condition = sel.typeCondition?.name.value;
      if (condition != null && !schema.getType(condition)) {
        return false;
      }
      return (
        !conditionMatches(schema, condition, type) ||
        visit({ selectionSet: sel.selectionSet, gates: addGates(gates, sel.directives) })
      );
    });
  return selections.every(visit) ? fields : null;
}

export function objectTypesOf(
  schema: GraphQLSchema,
  typeName: string,
): readonly GraphQLObjectType[] {
  const type = schema.getType(typeName);
  if (isObjectType(type)) {
    return [type];
  }
  return isAbstractType(type) ? schema.getPossibleTypes(type) : [];
}

export function selectionsOf(fields: readonly GatedField[]): GatedSelection[] {
  return fields.flatMap(({ field, gates }) =>
    field.selectionSet ? [{ selectionSet: field.selectionSet, gates }] : [],
  );
}

/** `have` runs whenever `need` does, and carries every other directive it has. */
function gatesCover(have: readonly string[], need: readonly string[]): boolean {
  return (
    have.every(gate => need.includes(gate)) &&
    need.every(gate => SKIP_INCLUDE_GATE.test(gate) || have.includes(gate))
  );
}

type CoverOptions = {
  /** Finds fields that the subgraph schema lacks because `@provides` adds them. */
  gatewaySchema?: GraphQLSchema;
  /** Whether a leaf field that `have` lacks, on `type` at `path` below, comes from elsewhere. */
  fetchedBelow?: (
    path: readonly string[],
    type: GraphQLObjectType,
    leaf: GatedSelection,
  ) => boolean;
};

/**
 * True when `have` returns every field `need` asks for on an object of `type`:
 * same response key, field, and arguments, whenever `need` is active.
 */
export function selectionCoversType(
  subschema: Subschema,
  have: readonly GatedSelection[],
  need: readonly GatedSelection[],
  type: GraphQLObjectType,
  options: CoverOptions = {},
  path: readonly string[] = [],
): boolean {
  const { schema } = subschema;
  const haveFields = fieldsOnType(schema, have, type);
  const needFields = fieldsOnType(schema, need, type);
  if (haveFields == null || needFields == null) {
    return false;
  }
  return needFields.every(({ field, gates }) => {
    const key = fieldNodeKey(field);
    const sources = haveFields.filter(
      h => fieldNodeKey(h.field) === key && gatesCover(h.gates, gates),
    );
    if (!sources.length) {
      return (
        path.length > 0 &&
        !field.selectionSet &&
        !!options.fetchedBelow?.(path, type, {
          selectionSet: { kind: Kind.SELECTION_SET, selections: [field] },
          gates,
        })
      );
    }
    if (field.name.value === '__typename') {
      return true;
    }
    // These values depend on what the entity request sends with its keys.
    const mergeField = subschema.merge?.[type.name]?.fields?.[field.name.value];
    const gatewayType = options.gatewaySchema?.getType(type.name);
    const fieldDef =
      type.getFields()[field.name.value] ??
      (isObjectType(gatewayType) ? gatewayType.getFields()[field.name.value] : undefined);
    if (!fieldDef || mergeField?.computed || mergeField?.contextArguments?.length) {
      return false;
    }
    if (!field.selectionSet) {
      return true;
    }
    const haveNested = selectionsOf(sources);
    const needNested = [{ selectionSet: field.selectionSet, gates }];
    return objectTypesOf(schema, getNamedType(fieldDef.type).name).every(nestedType =>
      selectionCoversType(subschema, haveNested, needNested, nestedType, options, [
        ...path,
        responseKeyOf(field),
      ]),
    );
  });
}

/** What the root field selects on the objects at `path`, and which types they can be. */
function rootSelectionAt(
  { subschema: { schema }, field }: RootProducer,
  path: readonly PathSegment[],
): { selections: readonly GatedSelection[]; types: readonly GraphQLObjectType[] } | undefined {
  const rootType = schema.getQueryType()?.getFields()[field.name.value]?.type;
  if (!rootType || !field.selectionSet || path[0] !== responseKeyOf(field)) {
    return undefined;
  }
  let selections: readonly GatedSelection[] = [
    { selectionSet: field.selectionSet, gates: NO_GATES },
  ];
  let types = objectTypesOf(schema, getNamedType(rootType).name);
  for (const segment of path.slice(1)) {
    if (typeof segment === 'number') {
      continue;
    }
    // Every object on the way down must reach `path` through the same ungated
    // fields. Otherwise some objects there carry a different selection.
    let shared: GatedField[] | undefined;
    const nextTypes = new Set<GraphQLObjectType>();
    for (const type of types) {
      const steps = fieldsOnType(schema, selections, type)?.filter(
        step => responseKeyOf(step.field) === segment,
      );
      const fieldType = steps?.[0] && type.getFields()[steps[0].field.name.value]?.type;
      if (!steps || !fieldType || steps.some(step => step.gates.length > 0)) {
        return undefined;
      }
      shared ??= steps;
      if (steps.length !== shared.length || steps.some((s, i) => s.field !== shared![i]!.field)) {
        return undefined;
      }
      for (const nestedType of objectTypesOf(schema, getNamedType(fieldType).name)) {
        nextTypes.add(nestedType);
      }
    }
    if (!shared) {
      return undefined;
    }
    selections = selectionsOf(shared);
    types = [...nextTypes];
  }
  return { selections, types };
}

/**
 * True when the root field already returns everything `fetch` would ask the same
 * subgraph for, on every `fetch.entityTypeName` object at `path`.
 */
export function rootFieldCoversFetch(
  root: RootProducer,
  fetch: FetchNode,
  path: readonly PathSegment[],
  planCtx: PlanCtx,
): boolean {
  const { subschema } = root;
  if (
    subschema !== fetch.subschema ||
    fetch.entityTypeName == null ||
    fetch.resolveToWrite != null ||
    fetch.contextArguments != null
  ) {
    return false;
  }
  const at = rootSelectionAt(root, path);
  const entityTypes = objectTypesOf(subschema.schema, fetch.entityTypeName).filter(type =>
    at?.types.includes(type),
  );
  if (!at || !entityTypes.length) {
    return false;
  }
  const selectionSet = entityFetchRequestSelection(
    subschema,
    fetch.selectionSet,
    fetch.entityTypeName,
    planCtx,
  );
  const needed = [{ selectionSet, gates: NO_GATES }];
  return entityTypes.every(type => selectionCoversType(subschema, at.selections, needed, type));
}

export function selectsKey(
  schema: GraphQLSchema,
  selections: readonly GatedSelection[],
  type: GraphQLObjectType,
  key: string,
): boolean {
  return !!fieldsOnType(schema, selections, type)?.some(
    ({ field, gates }) =>
      field.name.value === key &&
      gates.length === 0 &&
      (!field.alias || field.alias.value === key || isMarkedPlannerStitchKeyInject(field)),
  );
}

/** True when the root field selects merge key `key` on every object at `path`. */
export function rootFieldSelectsKey(
  root: RootProducer,
  path: readonly PathSegment[],
  key: string,
): boolean {
  const { schema } = root.subschema;
  const at = rootSelectionAt(root, path);
  return at != null && at.types.every(type => selectsKey(schema, at.selections, type, key));
}

/** True when an entity request for `selectionSet` returns merge key `key`. */
export function entityFetchSelectsKey(
  subschema: Subschema,
  selectionSet: SelectionSetNode,
  entityTypeName: string,
  key: string,
  planCtx: PlanCtx,
): boolean {
  const { schema } = subschema;
  const requested = entityFetchRequestSelection(subschema, selectionSet, entityTypeName, planCtx);
  const types = objectTypesOf(schema, entityTypeName);
  return (
    types.length > 0 &&
    types.every(type =>
      selectsKey(schema, [{ selectionSet: requested, gates: NO_GATES }], type, key),
    )
  );
}

export function rootFieldsOf(node: FetchNode): readonly FieldNode[] {
  return node.rootFields ?? (node.rootField ? [node.rootField] : []);
}

/** Root fields of a query that can stand in for a later entity fetch. */
export function rootProducersOf(nodes: readonly QueryPlanNode[]): RootProducer[] {
  return nodes.flatMap(node =>
    node.kind === 'Fetch' &&
    node.entityTypeName == null &&
    node.resolveToWrite == null &&
    node.contextArguments == null &&
    // Transforms can drop or rename what the subgraph is asked for.
    !node.subschema.transforms?.length
      ? rootFieldsOf(node).map(field => ({
          id: node.id,
          completesIds: node.completesIds,
          subschema: node.subschema,
          field,
        }))
      : [],
  );
}
