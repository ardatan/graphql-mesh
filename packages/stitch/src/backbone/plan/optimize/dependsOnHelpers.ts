import {
  getNamedType,
  isAbstractType,
  isObjectType,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLField,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { typeMatchesContextProvider, typeNamesAlongFlattenPath } from '../../contextArguments.js';
import type { PathSegment, StitchContextPathSegment } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';

/**
 * True when `selectionSet` nests fields matching `suffix` (path segments after
 * an earlier flatten path). Entity nodes only "produce" deeper paths when their
 * selection actually returns those nested objects - hydrating inStock on
 * Product does not create Product.reviews.author.
 */
export function selectionProducesPathSuffix(
  selectionSet: SelectionSetNode,
  suffix: PathSegment[],
  fragments?: Record<string, FragmentDefinitionNode>,
): boolean {
  if (!suffix.length) {
    return true;
  }
  const head = suffix[0];
  if (typeof head !== 'string') {
    return selectionProducesPathSuffix(selectionSet, suffix.slice(1), fragments);
  }
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      // Abstract parent selections nest entity paths under inline fragments
      // (`blocks { ... on BrandSpotlight { brand { … } } }`). Skipping them
      // left nested entity nodes with empty dependsOn (wave-0 races).
      if (selectionProducesPathSuffix(sel.selectionSet, suffix, fragments)) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      // Stub/requires paths often live under client fragments
      // (`posts { ...PostPageFragment }` → rating). Without expanding spreads,
      // deeper entity nodes (Rating/Comment) get empty dependsOn and race.
      const frag = fragments?.[sel.name.value];
      if (frag && selectionProducesPathSuffix(frag.selectionSet, suffix, fragments)) {
        return true;
      }
      continue;
    }
    if (sel.kind !== Kind.FIELD) {
      continue;
    }
    const key = sel.alias?.value ?? sel.name.value;
    if (key !== head) {
      continue;
    }
    if (suffix.length === 1) {
      return true;
    }
    // The field can be there more than once (`twin { qty } twin { twin { kind } }`).
    if (
      sel.selectionSet &&
      selectionProducesPathSuffix(sel.selectionSet, suffix.slice(1), fragments)
    ) {
      return true;
    }
  }
  return false;
}

/** True when the selection names the first segment of `suffix` as a field. */
export function selectionTouchesPathSuffix(
  selectionSet: SelectionSetNode,
  suffix: PathSegment[],
): boolean {
  if (!suffix.length) {
    return false;
  }
  const head = suffix[0];
  if (typeof head !== 'string') {
    return selectionTouchesPathSuffix(selectionSet, suffix.slice(1));
  }
  for (const sel of selectionSet.selections) {
    if (sel.kind !== Kind.FIELD) {
      continue;
    }
    if ((sel.alias?.value ?? sel.name.value) === head) {
      return true;
    }
  }
  return false;
}

/**
 * Flatten-path prefix ending at the nearest declared `@context` provider for
 * `laterPath` (types along the path: index i ↔ path.slice(0, i)).
 * Passes the in-flight operation so response-key aliases (`people: users`)
 * resolve to the real field and the User provider is still found.
 */

export function contextProviderPathPrefix(
  schema: GraphQLSchema,
  laterPath: PathSegment[],
  providers: readonly string[],
  planCtx?: PlanCtx,
): PathSegment[] | null {
  if (!providers.length) {
    return null;
  }
  const operation = planCtx?.operation;
  const rootType =
    operation?.operation === 'mutation'
      ? schema.getMutationType()
      : operation?.operation === 'subscription'
        ? schema.getSubscriptionType()
        : schema.getQueryType();
  const typeNames = typeNamesAlongFlattenPath(schema, laterPath, {
    rootType,
    operation,
    fragments: planCtx?.fragments,
  });
  // typeNames[0] is the root; skip the entity at the end.
  for (let i = typeNames.length - 2; i >= 0; i--) {
    if (typeMatchesContextProvider(schema, typeNames[i]!, providers)) {
      return laterPath.slice(0, i);
    }
  }
  return null;
}

export function addKeyPathsFromContextPath(
  path: StitchContextPathSegment[],
  out: string[][],
  prefix: string[] = [],
): void {
  if (!path.length) {
    if (prefix.length) {
      out.push([...prefix]);
    }
    return;
  }
  const [head, ...rest] = path;
  if (!head) {
    return;
  }
  if ('Key' in head) {
    addKeyPathsFromContextPath(rest, out, [...prefix, head.Key]);
    return;
  }
  if ('TypenameEquals' in head) {
    addKeyPathsFromContextPath(rest, out, prefix);
    return;
  }
  if ('Alternatives' in head) {
    for (const alt of head.Alternatives) {
      addKeyPathsFromContextPath([...alt, ...rest], out, prefix);
    }
  }
}

export function keySelectionSetsForSubschema(
  merged: StitchingInfo['mergedTypes'][string] | undefined,
  subschema: Subschema,
): SelectionSetNode[] {
  if (!merged) {
    return [];
  }
  const entrySels = merged.entryPointSelectionSets?.get(subschema);
  if (entrySels != null && entrySels.length > 0) {
    return entrySels;
  }
  const single = merged.selectionSets.get(subschema);
  return single != null ? [single] : [];
}

/** Every selection of the field `name`, also those in inline fragments. */
export function fieldsNamed(selections: readonly SelectionNode[], name: string): FieldNode[] {
  return selections.flatMap(selection => {
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      return fieldsNamed(selection.selectionSet.selections, name);
    }
    return selection.kind === Kind.FIELD && selection.name.value === name ? [selection] : [];
  });
}

/**
 * True when both sides select a common leaf. Compares objects field by field:
 * `depot { dock }` has nothing of the key `depot { code }`.
 */
export function selectionsShareLeaf(
  a: readonly SelectionNode[],
  b: readonly SelectionNode[],
): boolean {
  return a.some(selection => {
    if (selection.kind === Kind.INLINE_FRAGMENT) {
      return selectionsShareLeaf(selection.selectionSet.selections, b);
    }
    if (selection.kind !== Kind.FIELD || selection.name.value === '__typename') {
      return false;
    }
    return fieldsNamed(b, selection.name.value).some(
      field =>
        !selection.selectionSet ||
        !field.selectionSet ||
        selectionsShareLeaf(selection.selectionSet.selections, field.selectionSet.selections),
    );
  });
}

/** The object types a value of `type` can have. */
export function possibleObjectTypes(
  type: GraphQLNamedType | undefined,
  schema: GraphQLSchema | undefined,
): GraphQLObjectType[] {
  if (isObjectType(type)) {
    return [type];
  }
  return schema && isAbstractType(type) ? [...schema.getPossibleTypes(type)] : [];
}

/**
 * False when `path` below `typeName` names a field the subgraph does not have. A planned
 * selection can name such a field, but its document leaves it out.
 */
export function pathExistsInSchema(
  schema: GraphQLSchema | undefined,
  typeName: string | undefined,
  path: readonly PathSegment[],
  selectionSet: SelectionSetNode,
  fragments?: Record<string, FragmentDefinitionNode>,
): boolean {
  let current: readonly SelectionNode[] = selectionSet.selections;
  let types = possibleObjectTypes(typeName ? schema?.getType(typeName) : undefined, schema);
  for (const segment of path) {
    if (typeof segment !== 'string') {
      continue;
    }
    if (!types.length) {
      return true;
    }
    const selected = fieldsWithResponseKey(current, segment, fragments);
    const fieldName = selected[0]?.name.value;
    const fields: GraphQLField<unknown, unknown>[] = fieldName
      ? types.flatMap(type => type.getFields()[fieldName] ?? [])
      : [];
    if (!fields.length) {
      return false;
    }
    types = fields.flatMap(field => possibleObjectTypes(getNamedType(field.type), schema));
    current = selected.flatMap(({ selectionSet: nested }) => nested?.selections ?? []);
  }
  return true;
}

export function fieldsWithResponseKey(
  selections: readonly SelectionNode[],
  key: string,
  fragments?: Record<string, FragmentDefinitionNode>,
): FieldNode[] {
  return selections.flatMap(selection => {
    if (selection.kind === Kind.FIELD) {
      return (selection.alias?.value ?? selection.name.value) === key ? [selection] : [];
    }
    const nested =
      selection.kind === Kind.INLINE_FRAGMENT ? selection : fragments?.[selection.name.value];
    return nested ? fieldsWithResponseKey(nested.selectionSet.selections, key, fragments) : [];
  });
}
