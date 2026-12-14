import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  Kind,
  parse,
  print,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type {
  MergedFieldConfig,
  MergedFieldContextArgument,
  StitchingInfo,
  Subschema,
} from '@graphql-tools/delegate';
import { findContextMergeFieldConfig } from './plan/planCaches.js';
import type { PlanCtx } from './plan/resolveTo/deps.js';
import type { PathSegment, StitchContextArgument, StitchContextPathSegment } from './types.js';

/**
 * Merge field config for `fieldName` on `typeName` owned by `subschema`,
 * including entry-split clones that share the same transformed schema.
 */
export function findMergeFieldConfig(
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  typeName: string,
  fieldName: string,
  planCtx?: PlanCtx,
): MergedFieldConfig | undefined {
  if (planCtx) {
    return findContextMergeFieldConfig(planCtx, subschema, typeName, fieldName);
  }
  const direct = subschema.merge?.[typeName]?.fields?.[fieldName];
  if (direct?.contextArguments?.length || direct?.selectionSet || direct?.computed) {
    return direct;
  }
  // Entry-split clones (requires-with-argument-conflict) share the schema.
  for (const [, other] of stitchingInfo.subschemaMap) {
    if (other === subschema) {
      continue;
    }
    if (other.transformedSchema !== subschema.transformedSchema) {
      continue;
    }
    const fields = other.merge?.[typeName]?.fields?.[fieldName];
    if (fields?.contextArguments?.length || fields?.selectionSet || fields?.computed) {
      return fields;
    }
  }
  return direct;
}

/** True when any selected field on this entity node needs `@fromContext`. */
export function selectionHasContextArguments(
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  typeName: string,
  selectionSet: SelectionSetNode,
  planCtx?: PlanCtx,
): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const on = sel.typeCondition?.name.value ?? typeName;
      if (selectionHasContextArguments(stitchingInfo, subschema, on, sel.selectionSet, planCtx)) {
        return true;
      }
      continue;
    }
    if (sel.kind !== Kind.FIELD || sel.name.value === '__typename') {
      continue;
    }
    const cfg = findMergeFieldConfig(stitchingInfo, subschema, typeName, sel.name.value, planCtx);
    if (cfg?.contextArguments?.length) {
      return true;
    }
  }
  return false;
}

/**
 * Parse a Federation context selection string (` { currency }` or
 * `... on Foo { prop }`) into rewrite path segments after Parent depth.
 */
export function parseContextSelectionPath(selection: string): StitchContextPathSegment[] {
  const trimmed = selection.trim();
  const wrapped = trimmed.startsWith('{') ? trimmed : `{ ${trimmed} }`;
  let document;
  try {
    document = parse(wrapped, { noLocation: true });
  } catch {
    return [];
  }
  const op = document.definitions[0];
  if (op?.kind !== Kind.OPERATION_DEFINITION) {
    return [];
  }
  return selectionSetToPath(op.selectionSet.selections);
}

/**
 * Flatten a context selection into rewrite segments. Sibling inline fragments
 * with type conditions are kept as `Alternatives` (not one sequential path),
 * so `... on A { x } ... on B { y }` matches whichever provider type applies.
 */
function selectionSetToPath(selections: readonly SelectionNode[]): StitchContextPathSegment[] {
  const typedFrags: Array<{ typeName: string; selections: readonly SelectionNode[] }> = [];
  const rest: SelectionNode[] = [];
  for (const sel of selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT && sel.typeCondition) {
      typedFrags.push({
        typeName: sel.typeCondition.name.value,
        selections: sel.selectionSet.selections,
      });
      continue;
    }
    rest.push(sel);
  }

  const path: StitchContextPathSegment[] = [];
  for (const sel of rest) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      // Untyped fragment: fold children into this path.
      path.push(...selectionSetToPath(sel.selectionSet.selections));
      continue;
    }
    if (sel.kind === Kind.FIELD) {
      path.push({ Key: sel.name.value });
      if (sel.selectionSet) {
        path.push(...selectionSetToPath(sel.selectionSet.selections));
      }
    }
  }

  if (!typedFrags.length) {
    return path;
  }

  if (typedFrags.length === 1) {
    const frag = typedFrags[0]!;
    path.push({ TypenameEquals: [frag.typeName] });
    path.push(...selectionSetToPath(frag.selections));
    return path;
  }

  // Disjoint type-conditioned branches are alternatives, not a sequence.
  path.push({
    Alternatives: typedFrags.map(frag => [
      { TypenameEquals: [frag.typeName] },
      ...selectionSetToPath(frag.selections),
    ]),
  });
  return path;
}

/**
 * Resolve object type names along a flatten path from the operation root
 * (list indexes are ignored; only field name segments matter).
 *
 * Flatten paths use response keys (aliases). When `operation` is provided,
 * each key is resolved to the schema field via the operation selection tree.
 */
export function typeNamesAlongFlattenPath(
  schema: GraphQLSchema,
  flattenPath: PathSegment[],
  options?: {
    rootType?: GraphQLObjectType | null;
    operation?: OperationDefinitionNode;
    fragments?: Record<string, FragmentDefinitionNode>;
  },
): string[] {
  const rootType = options?.rootType ?? schema.getQueryType();
  if (!rootType) {
    return [];
  }
  const types: string[] = [rootType.name];
  let current: GraphQLNamedType = rootType;
  let selections: readonly SelectionNode[] | undefined =
    options?.operation?.selectionSet.selections;
  const fragments = options?.fragments;

  for (const segment of flattenPath) {
    if (typeof segment === 'number') {
      continue;
    }
    // Unions may carry `@context`; resolve applicable fragments before
    // requiring a type with fields (e.g. account → ... on User → transactions).
    const canResolveSelection =
      isObjectType(current) || isInterfaceType(current) || isUnionType(current);
    if (!current || !canResolveSelection) {
      break;
    }
    let fieldName = segment;
    let nextSelections: readonly SelectionNode[] | undefined;
    if (selections) {
      const resolved = resolveSelectionForResponseKey(
        schema,
        current,
        selections,
        segment,
        fragments,
      );
      if (!resolved) {
        break;
      }
      fieldName = resolved.fieldName;
      nextSelections = resolved.childSelections;
      if (resolved.concreteType) {
        // Keep the declared field type for provider matching; record the
        // narrowed concrete separately only for continuing the walk.
        // Provider check accepts implementers of interface providers.
        current = resolved.concreteType;
        types[types.length - 1] = current.name;
      }
    }
    if (!(isObjectType(current) || isInterfaceType(current))) {
      break;
    }
    const field = current.getFields()[fieldName];
    if (!field) {
      break;
    }
    const named = getNamedType(field.type as GraphQLOutputType);
    types.push(named.name);
    current = named;
    selections = nextSelections;
  }
  return types;
}

function resolveSelectionForResponseKey(
  schema: GraphQLSchema,
  parentType: GraphQLNamedType,
  selections: readonly SelectionNode[],
  responseKey: string,
  fragments?: Record<string, FragmentDefinitionNode>,
): {
  fieldName: string;
  childSelections?: readonly SelectionNode[];
  concreteType?: GraphQLNamedType;
} | null {
  // Combine every same-response-key selection (including via named/inline
  // fragments) so `{ wrapper { id } wrapper { transactions } }` still reaches
  // nested fields under the second selection.
  let fieldName: string | undefined;
  let concreteType: GraphQLNamedType | undefined;
  const childParts: SelectionNode[] = [];
  let matched = false;

  const consider = (found: {
    fieldName: string;
    childSelections?: readonly SelectionNode[];
    concreteType?: GraphQLNamedType;
  }) => {
    // Keep the first match's field/type for provider matching. Later mutually
    // exclusive fragments (`... on User` then `... on Org`) must not overwrite
    // concreteType with the last branch. Still combine children so repeated
    // same-key selections (`wrapper { id }` + `wrapper { transactions }`) merge.
    if (!matched) {
      fieldName = found.fieldName;
      if (found.concreteType) {
        concreteType = found.concreteType;
      }
    }
    matched = true;
    if (found.childSelections?.length) {
      childParts.push(...found.childSelections);
    }
  };

  for (const sel of selections) {
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const frag = fragments?.[sel.name.value];
      if (!frag) {
        continue;
      }
      let fragType = parentType;
      const named = schema.getType(frag.typeCondition.name.value);
      if (named) {
        fragType = named;
      }
      const found = resolveSelectionForResponseKey(
        schema,
        fragType,
        frag.selectionSet.selections,
        responseKey,
        fragments,
      );
      if (found) {
        consider({
          ...found,
          concreteType: found.concreteType ?? (named && named !== parentType ? named : undefined),
        });
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      let fragType = parentType;
      if (sel.typeCondition) {
        const named = schema.getType(sel.typeCondition.name.value);
        if (named) {
          fragType = named;
        }
      }
      const found = resolveSelectionForResponseKey(
        schema,
        fragType,
        sel.selectionSet.selections,
        responseKey,
        fragments,
      );
      if (found) {
        consider({
          ...found,
          concreteType: found.concreteType ?? (sel.typeCondition ? fragType : undefined),
        });
      }
      continue;
    }
    if (sel.kind !== Kind.FIELD) {
      continue;
    }
    const key = sel.alias?.value ?? sel.name.value;
    if (key !== responseKey) {
      continue;
    }
    consider({
      fieldName: sel.name.value,
      childSelections: sel.selectionSet?.selections,
    });
  }
  if (!matched || fieldName == null) {
    return null;
  }
  return {
    fieldName,
    childSelections: childParts.length ? childParts : undefined,
    concreteType,
  };
}

/** True when `typeName` is a listed provider or implements a provider interface. */
export function typeMatchesContextProvider(
  schema: GraphQLSchema,
  typeName: string,
  providers: readonly string[],
): boolean {
  if (providers.includes(typeName)) {
    return true;
  }
  const pathType = schema.getType(typeName);
  if (!pathType) {
    return false;
  }
  // Concrete path type: match when it implements an abstract provider, or
  // equals a concrete provider (handled above).
  if (isObjectType(pathType)) {
    for (const provider of providers) {
      const providerType = schema.getType(provider);
      if (
        providerType &&
        isAbstractType(providerType) &&
        schema.isSubType(providerType, pathType)
      ) {
        return true;
      }
    }
    return false;
  }
  // Abstract path type (interface/union) without a type condition: match when
  // any concrete provider can appear under it so plan-time still attaches
  // contextArguments; execute resolves the runtime __typename.
  if (isAbstractType(pathType)) {
    for (const provider of providers) {
      const providerType = schema.getType(provider);
      if (providerType && isObjectType(providerType) && schema.isSubType(pathType, providerType)) {
        return true;
      }
      if (providerType && isAbstractType(providerType)) {
        // Provider is also abstract: treat as match when the path type is the
        // same abstract or a related abstract that shares possible types.
        if (provider === typeName) {
          return true;
        }
      }
    }
  }
  return false;
}

/** `@context` providers for a context name (from `stitchSchemas({ contextProviders })`). */
export function getContextProviders(
  _schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  contextName: string,
): string[] {
  return stitchingInfo.contextProviders?.[contextName] ?? [];
}

/**
 * Allocation key for one provider occurrence on a flatten path: the path
 * prefix to that ancestor. User vs Cart (or two Carts on different branches)
 * must not share ResponseKey prediction state — injection occupancy is
 * per object level.
 */
export function providerOccurrenceAllocKey(
  flattenPath: PathSegment[],
  parentDepth: number,
): string {
  const prefixLen = Math.max(0, flattenPath.length - parentDepth);
  return flattenPath.slice(0, prefixLen).map(String).join('\0');
}

/**
 * Build context rewrites for every `@fromContext` field in an entity selection
 * at `flattenPath`. Returns undefined when the node has no contextual args.
 */
export function buildContextArgumentsForFetch(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  entityTypeName: string,
  selectionSet: SelectionSetNode,
  flattenPath: PathSegment[],
  variableCounter: { n: number },
  options?: {
    rootType?: GraphQLObjectType | null;
    operation?: OperationDefinitionNode;
    fragments?: Record<string, FragmentDefinitionNode>;
    /** Client variable names that must not collide with generated `__context_N`. */
    reservedVariableNames?: ReadonlySet<string>;
    /**
     * Per provider-occurrence ResponseKey allocation. Sequential bridges on
     * the same provider share a set; different ancestors (User vs Cart) do not.
     */
    allocatedBridgeKeysByProvider?: Map<string, Set<string>>;
  },
): StitchContextArgument[] | undefined {
  const typeNames = typeNamesAlongFlattenPath(schema, flattenPath, options);
  // typeNames includes root; last entry is the entity type at flattenPath.
  const out: StitchContextArgument[] = [];
  const allocatedBridgeKeysByProvider =
    options?.allocatedBridgeKeysByProvider ?? new Map<string, Set<string>>();
  collectContextArgsFromSelection(
    schema,
    stitchingInfo,
    subschema,
    entityTypeName,
    selectionSet,
    typeNames,
    flattenPath,
    variableCounter,
    out,
    { ...options, allocatedBridgeKeysByProvider },
  );
  return out.length ? out : undefined;
}

function collectContextArgsFromSelection(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  typeName: string,
  selectionSet: SelectionSetNode,
  typeNamesAlongPath: string[],
  flattenPath: PathSegment[],
  variableCounter: { n: number },
  out: StitchContextArgument[],
  options?: {
    rootType?: GraphQLObjectType | null;
    operation?: OperationDefinitionNode;
    fragments?: Record<string, FragmentDefinitionNode>;
    reservedVariableNames?: ReadonlySet<string>;
    allocatedBridgeKeysByProvider?: Map<string, Set<string>>;
  },
): void {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const on = sel.typeCondition?.name.value ?? typeName;
      collectContextArgsFromSelection(
        schema,
        stitchingInfo,
        subschema,
        on,
        sel.selectionSet,
        typeNamesAlongPath,
        flattenPath,
        variableCounter,
        out,
        options,
      );
      continue;
    }
    if (sel.kind !== Kind.FIELD || sel.name.value === '__typename') {
      continue;
    }
    const cfg = findMergeFieldConfig(stitchingInfo, subschema, typeName, sel.name.value);
    if (!cfg?.contextArguments?.length) {
      continue;
    }
    for (const ca of cfg.contextArguments) {
      // Aliased occurrences of the same field on the same type share one
      // rewrite variable. Distinct typed branches (`... on Sale` vs
      // `... on Refund`) keep separate bindings.
      if (
        out.some(
          existing =>
            existing.fieldName === sel.name.value &&
            existing.argName === ca.name &&
            (existing.typeCondition ?? typeName) === typeName,
        )
      ) {
        continue;
      }
      const rewrite = resolveContextRewrite(
        schema,
        stitchingInfo,
        typeNamesAlongPath,
        flattenPath,
        ca,
        variableCounter,
        options,
      );
      if (rewrite) {
        out.push({ ...rewrite, fieldName: sel.name.value, typeCondition: typeName });
      }
    }
  }
}

function allocateContextVariableName(
  variableCounter: { n: number },
  reservedVariableNames?: ReadonlySet<string>,
): string {
  while (true) {
    const variableName = `__context_${variableCounter.n++}`;
    if (!reservedVariableNames?.has(variableName)) {
      return variableName;
    }
  }
}

function resolveContextRewrite(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  typeNamesAlongPath: string[],
  flattenPath: PathSegment[],
  ca: MergedFieldContextArgument,
  variableCounter: { n: number },
  options?: {
    operation?: OperationDefinitionNode;
    fragments?: Record<string, FragmentDefinitionNode>;
    reservedVariableNames?: ReadonlySet<string>;
    allocatedBridgeKeysByProvider?: Map<string, Set<string>>;
  },
): StitchContextArgument | undefined {
  const providers = getContextProviders(schema, stitchingInfo, ca.context);
  if (!providers.length || typeNamesAlongPath.length < 2) {
    return undefined;
  }
  // Walk from entity toward root; nearest provider wins (exact or implementer).
  for (let i = typeNamesAlongPath.length - 2; i >= 0; i--) {
    const typeName = typeNamesAlongPath[i]!;
    if (!typeMatchesContextProvider(schema, typeName, providers)) {
      continue;
    }
    const parentDepth = typeNamesAlongPath.length - 1 - i;
    let selectionPath = parseContextSelectionPath(ca.selection);
    // Carry exact bridge response keys from the injected operation selections
    // so a client `__mesh_ctx_currency_1: id` cannot shadow `__mesh_ctx_currency_2`.
    if (options?.operation) {
      const providerSelections = selectionsAtFlattenPrefix(
        options.operation.selectionSet.selections,
        flattenPath,
        flattenPath.length - parentDepth,
        options.fragments,
      );
      // Scope allocation to this provider occurrence (path prefix), not a
      // Fetch-wide set — User.x must not force Cart.x_1 onto `__mesh_ctx_x_1_1`.
      let allocatedForProvider: Set<string> | undefined;
      if (options.allocatedBridgeKeysByProvider) {
        const occKey = providerOccurrenceAllocKey(flattenPath, parentDepth);
        let set = options.allocatedBridgeKeysByProvider.get(occKey);
        if (!set) {
          set = new Set();
          options.allocatedBridgeKeysByProvider.set(occKey, set);
        }
        allocatedForProvider = set;
      }
      selectionPath = applyBridgeResponseKeys(
        selectionPath,
        providerSelections,
        options.fragments,
        allocatedForProvider,
      );
    }
    return {
      fieldName: '', // filled by caller
      argName: ca.name,
      variableName: allocateContextVariableName(variableCounter, options?.reservedVariableNames),
      type: ca.type,
      parentDepth,
      providerTypeNames: [...providers],
      selectionPath,
    };
  }
  return undefined;
}

/**
 * Child selections under the field at `flattenPath[0..prefixLen)`.
 * Used to find injected context-bridge aliases on the provider.
 */
function selectionsAtFlattenPrefix(
  selections: readonly SelectionNode[],
  flattenPath: PathSegment[],
  prefixLen: number,
  fragments?: Record<string, FragmentDefinitionNode>,
): readonly SelectionNode[] {
  let current: readonly SelectionNode[] = selections;
  for (let i = 0; i < prefixLen; i++) {
    const segment = flattenPath[i]!;
    if (typeof segment === 'number') {
      continue;
    }
    const field = findFieldSelectionByResponseKey(current, segment, fragments);
    current = field?.selectionSet?.selections ?? [];
  }
  return current;
}

function findFieldSelectionByResponseKey(
  selections: readonly SelectionNode[],
  responseKey: string,
  fragments?: Record<string, FragmentDefinitionNode>,
): FieldNode | undefined {
  for (const sel of selections) {
    if (sel.kind === Kind.FIELD) {
      if ((sel.alias?.value ?? sel.name.value) === responseKey) {
        return sel;
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const found = findFieldSelectionByResponseKey(
        sel.selectionSet.selections,
        responseKey,
        fragments,
      );
      if (found) {
        return found;
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD && fragments) {
      const frag = fragments[sel.name.value];
      if (!frag) {
        continue;
      }
      const found = findFieldSelectionByResponseKey(
        frag.selectionSet.selections,
        responseKey,
        fragments,
      );
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

/**
 * Collect response keys (and unaliased schema field names that satisfy a
 * bridge) through fields, inline fragments, and named fragment spreads.
 *
 * - `occupied`: every response key that might appear (including under `@skip`).
 *   Alias conflicts use this set so gated `currency: id @skip` still forces
 *   `__mesh_ctx_*` (field-merge stays valid when the gate is off).
 * - `unconditionalOccupied`: keys guaranteed to execute when their type
 *   condition matches — gated fields are excluded (used for coverage bookkeeping).
 * - `seenUnaliased`: unconditional unaliased fields that fully cover every
 *   runtime type (typed/narrowing fragments and args disqualify reuse).
 */
function collectResponseKeyOccupancy(
  selections: readonly SelectionNode[],
  occupied: Set<string>,
  seenUnaliased: Set<string>,
  fragments?: Record<string, FragmentDefinitionNode>,
  visitedFragments?: Set<string>,
  enclosingConditional = false,
  enclosingNarrowed = false,
  unconditionalOccupied?: Set<string>,
): void {
  const visited = visitedFragments ?? new Set<string>();
  const uncOccupied = unconditionalOccupied ?? new Set<string>();
  for (const sel of selections) {
    if (sel.kind === Kind.FIELD) {
      const responseKey = sel.alias?.value ?? sel.name.value;
      occupied.add(responseKey);
      const fieldConditional = enclosingConditional || fieldHasConditionalDirective(sel);
      if (!fieldConditional) {
        uncOccupied.add(responseKey);
      }
      if (
        sel.alias == null &&
        !fieldConditional &&
        !enclosingNarrowed &&
        !(sel.arguments && sel.arguments.length > 0)
      ) {
        seenUnaliased.add(sel.name.value);
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      collectResponseKeyOccupancy(
        sel.selectionSet.selections,
        occupied,
        seenUnaliased,
        fragments,
        visited,
        enclosingConditional || selectionHasConditionalDirective(sel),
        enclosingNarrowed || sel.typeCondition != null,
        uncOccupied,
      );
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD && fragments) {
      if (visited.has(sel.name.value)) {
        continue;
      }
      visited.add(sel.name.value);
      const frag = fragments[sel.name.value];
      if (frag) {
        collectResponseKeyOccupancy(
          frag.selectionSet.selections,
          occupied,
          seenUnaliased,
          fragments,
          visited,
          enclosingConditional || selectionHasConditionalDirective(sel),
          // Named fragments always carry a type condition → narrowing.
          true,
          uncOccupied,
        );
      }
      visited.delete(sel.name.value);
    }
  }
}

/**
 * Predict the response key `mergeBridgeFields` will use for a bridge named
 * `fieldName`, mirroring its allocation rules against current selections
 * (bridges are stamped onto the plan later; the client operation alone is
 * enough to reproduce the alias).
 *
 * Any occupied response key (including gated `currency: id @skip`) forces an
 * alias so the document stays field-merge valid when the gate is off. Only an
 * unconditional unaliased same-name field can supply the bridge without alias.
 */
function predictedBridgeResponseKey(
  selections: readonly SelectionNode[],
  fieldName: string,
  fragments?: Record<string, FragmentDefinitionNode>,
  /**
   * Extra response keys already allocated by earlier bridges against the same
   * provider selections (injection stamps aliases the original client AST
   * does not yet show).
   */
  extraOccupied?: ReadonlySet<string>,
): string {
  const occupied = new Set<string>();
  const seenUnaliased = new Set<string>();
  const unconditionalOccupied = new Set<string>();
  collectResponseKeyOccupancy(
    selections,
    occupied,
    seenUnaliased,
    fragments,
    undefined,
    false,
    false,
    unconditionalOccupied,
  );
  if (extraOccupied) {
    for (const k of extraOccupied) {
      occupied.add(k);
    }
  }
  // Unconditional unaliased client field can supply the bridge.
  if (seenUnaliased.has(fieldName)) {
    return fieldName;
  }
  // Any occupant (including conditional `currency: id @include`) forces an
  // alias so the document stays field-merge valid.
  if (!occupied.has(fieldName)) {
    return fieldName;
  }
  return allocateBridgeAlias(fieldName, occupied);
}

function applyBridgeResponseKeys(
  path: StitchContextPathSegment[],
  selections: readonly SelectionNode[],
  fragments?: Record<string, FragmentDefinitionNode>,
  /**
   * Accumulator of response keys allocated by earlier bridges / earlier
   * segments so sequential predictions do not collide on the same alias.
   */
  allocatedOccupied?: Set<string>,
): StitchContextPathSegment[] {
  let current = selections;
  // Occupancy is per GraphQL object level. Nested path segments (e.g.
  // `{ profile { profile } }`) must not see the parent's response keys, or the
  // inner field is forced onto `__mesh_ctx_*` while injection keeps the natural
  // name. `allocatedOccupied` still accumulates top-level keys for sequential
  // CAs against the same provider selections.
  let levelAllocated = new Set<string>(allocatedOccupied);
  let atProviderLevel = true;
  return path.map(seg => {
    if ('Alternatives' in seg) {
      // Typed alternatives (`... on A|B { someField }`) may share natural
      // response keys under different type conditions. Each alt starts from the
      // same pre-alternative snapshot so sibling branches do not force
      // `__mesh_ctx_*` on each other; only same-level keys sync back.
      const beforeAlts = new Set(levelAllocated);
      const alternatives = seg.Alternatives.map(alt => {
        const altAllocated = new Set(beforeAlts);
        return applyBridgeResponseKeys(alt, current, fragments, altAllocated);
      });
      for (const alt of alternatives) {
        const top = firstLevelResponseKey(alt);
        if (top) {
          levelAllocated.add(top);
          if (atProviderLevel) {
            allocatedOccupied?.add(top);
          }
        }
      }
      return { Alternatives: alternatives };
    }
    if ('TypenameEquals' in seg) {
      return seg;
    }
    // Always stamp ResponseKey — including the natural field name — so the
    // reader never falls back to a bare `__mesh_ctx_*` client alias that
    // happens to share the prefix while the bridge is unaliased `currency`.
    const responseKey = predictedBridgeResponseKey(current, seg.Key, fragments, levelAllocated);
    levelAllocated.add(responseKey);
    if (atProviderLevel) {
      allocatedOccupied?.add(responseKey);
    }
    const next: StitchContextPathSegment = { Key: seg.Key, ResponseKey: responseKey };
    if (responseKey === seg.Key) {
      // Unaliased field already present (or will be injected unaliased) —
      // descend for nested bridge keys.
      const existing = findFieldSelectionByResponseKey(current, seg.Key, fragments);
      if (
        existing &&
        !existing.alias &&
        !fieldHasConditionalDirective(existing) &&
        existing.name.value === seg.Key
      ) {
        current = existing.selectionSet?.selections ?? [];
      } else {
        current = [];
      }
    } else {
      // New aliased bridge — nested keys live only under that injection.
      current = [];
    }
    // Nested object level: fresh occupancy (parent names must not leak).
    levelAllocated = new Set<string>();
    atProviderLevel = false;
    return next;
  });
}

/** Top-level ResponseKey of a rewritten bridge path (skips nested segments). */
function firstLevelResponseKey(path: StitchContextPathSegment[]): string | undefined {
  for (const seg of path) {
    if ('Alternatives' in seg) {
      for (const alt of seg.Alternatives) {
        const top = firstLevelResponseKey(alt);
        if (top) {
          return top;
        }
      }
      continue;
    }
    if ('TypenameEquals' in seg) {
      continue;
    }
    return seg.ResponseKey ?? seg.Key;
  }
  return undefined;
}

/**
 * How many object parents from `entity` up to `ancestor` in the located
 * ancestors chain (`0` = entity itself). Matches `resolveContextAncestor`'s
 * depth indexing.
 */
export function contextProviderParentDepth(
  entity: Record<string, any>,
  ancestors: ReadonlyArray<object>,
  ancestor: Record<string, any>,
): number {
  if (ancestor === entity) {
    return 0;
  }
  for (let d = 1; d <= ancestors.length; d++) {
    if (ancestors[ancestors.length - d] === ancestor) {
      return d;
    }
  }
  return 0;
}

/**
 * Re-bind bridge ResponseKeys for one concrete flatten path. Coalesced
 * Fetches may stamp ResponseKey from `flattenPaths[0]` only; execute must
 * re-bind per entity path so `users` (natural currency) and `otherUsers`
 * (`currency: id` → aliased bridge) do not share the wrong key.
 *
 * `parentDepth` must be the provider depth for **this** flatten path (not the
 * representative depth from `flattenPaths[0]`): mixed-depth coalesce with
 * `users.transactions` + `users.wrapper.transactions` needs depth 1 vs 2 so
 * the selection prefix stays on `User`, not `Wrapper`.
 */
export function bindContextSelectionPathForFlattenPath(
  selectionPath: StitchContextPathSegment[],
  flattenPath: PathSegment[],
  parentDepth: number,
  operation: OperationDefinitionNode,
  fragments?: Record<string, FragmentDefinitionNode>,
  /**
   * Shared across sequential context args on the same provider selections so
   * re-prediction of `{ x }` / `{ x }` keeps distinct aliases (`__mesh_ctx_x`
   * then `__mesh_ctx_x_1`) instead of both landing on the same key.
   */
  allocatedOccupied?: Set<string>,
): StitchContextPathSegment[] {
  const providerSelections = selectionsAtFlattenPrefix(
    operation.selectionSet.selections,
    flattenPath,
    flattenPath.length - parentDepth,
    fragments,
  );
  // Strip prior ResponseKeys then re-apply for this path's provider selections.
  // Pass `allocatedOccupied` so later CAs see earlier predictions.
  const keysOnly = stripBridgeResponseKeys(selectionPath);
  return applyBridgeResponseKeys(keysOnly, providerSelections, fragments, allocatedOccupied);
}

function stripBridgeResponseKeys(path: StitchContextPathSegment[]): StitchContextPathSegment[] {
  return path.map(seg => {
    if ('Alternatives' in seg) {
      return { Alternatives: seg.Alternatives.map(stripBridgeResponseKeys) };
    }
    if ('TypenameEquals' in seg) {
      return seg;
    }
    return { Key: seg.Key };
  });
}

/**
 * Field nodes to inject onto a context provider ancestor so the rewrite can
 * read them (like `@requires` bridges, but on the ancestor type).
 * Preserves nested selection trees (e.g. `userCurrency { isoCode }`).
 */
export function contextBridgeFieldsForSelection(
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
  typeName: string,
  fieldName: string,
): SelectionNode[] {
  const cfg = findMergeFieldConfig(stitchingInfo, subschema, typeName, fieldName);
  if (!cfg?.contextArguments?.length) {
    return [];
  }
  const bridges: SelectionNode[] = [];
  const seen = new Set<string>();
  for (const ca of cfg.contextArguments) {
    for (const bridge of selectionStringToBridgeFields(ca.selection)) {
      const key = bridgeSelectionKey(bridge);
      if (seen.has(key)) {
        continue;
      }
      seen.add(key);
      bridges.push(bridge);
    }
  }
  return bridges;
}

function selectionStringToBridgeFields(selection: string): SelectionNode[] {
  const trimmed = selection.trim();
  const wrapped = trimmed.startsWith('{') ? trimmed : `{ ${trimmed} }`;
  let document;
  try {
    document = parse(wrapped, { noLocation: true });
  } catch {
    return [];
  }
  const op = document.definitions[0];
  if (op?.kind !== Kind.OPERATION_DEFINITION) {
    return [];
  }
  return selectionNodesToBridgeFields(op.selectionSet.selections);
}

/**
 * When a context bridge is noted against an abstract path type (interface /
 * union) because a concrete provider can appear under it, wrap bare fields
 * that are not defined on the abstract type in `... on Concrete { … }`.
 * Otherwise injection would place `{ currency }` directly on `Account` when
 * `currency` exists only on `User`.
 */
function adaptBridgeForAbstractProviderPath(
  schema: GraphQLSchema,
  pathTypeName: string,
  providers: readonly string[],
  bridge: SelectionNode,
): SelectionNode[] {
  const pathType = schema.getType(pathTypeName);
  if (!pathType || !isAbstractType(pathType)) {
    return [bridge];
  }
  // Already typed — keep as-is (typed bridges are the explicit contract).
  if (bridge.kind === Kind.INLINE_FRAGMENT && bridge.typeCondition) {
    return [bridge];
  }
  // Field defined on the interface itself can stay bare.
  if (
    bridge.kind === Kind.FIELD &&
    isInterfaceType(pathType) &&
    pathType.getFields()[bridge.name.value]
  ) {
    return [bridge];
  }
  const concreteProviders = providers.filter(p => {
    const providerType = schema.getType(p);
    return (
      providerType != null && isObjectType(providerType) && schema.isSubType(pathType, providerType)
    );
  });
  if (!concreteProviders.length) {
    return [bridge];
  }
  // Prefer concretes that actually own the field when the bridge is a field.
  const owners =
    bridge.kind === Kind.FIELD
      ? concreteProviders.filter(p => {
          const t = schema.getType(p);
          return t != null && isObjectType(t) && t.getFields()[bridge.name.value] != null;
        })
      : concreteProviders;
  const wrapOver = owners.length ? owners : concreteProviders;
  return wrapOver.map((p): SelectionNode => ({
    kind: Kind.INLINE_FRAGMENT,
    typeCondition: {
      kind: Kind.NAMED_TYPE,
      name: { kind: Kind.NAME, value: p },
    },
    selectionSet: {
      kind: Kind.SELECTION_SET,
      selections: [bridge],
    },
  }));
}

/**
 * Bridge selections for injection onto a context provider. Typed inline
 * fragments are preserved so union/interface member paths keep their fields.
 */
function selectionNodesToBridgeFields(selections: readonly SelectionNode[]): SelectionNode[] {
  const out: SelectionNode[] = [];
  for (const sel of selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (sel.typeCondition) {
        out.push({
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: sel.typeCondition,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: selectionNodesToBridgeFields(sel.selectionSet.selections),
          },
        });
      } else {
        out.push(...selectionNodesToBridgeFields(sel.selectionSet.selections));
      }
      continue;
    }
    if (sel.kind === Kind.FIELD) {
      out.push({
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: sel.name.value },
        selectionSet: sel.selectionSet
          ? {
              kind: Kind.SELECTION_SET,
              selections: selectionNodesToBridgeFields(sel.selectionSet.selections),
            }
          : undefined,
      });
    }
  }
  return out;
}

/**
 * Stable key for typed-bridge dedup. Includes `@skip`/`@include` on the
 * selection and recursively on children so a gated interior
 * (`... on User { currency @skip(if: true) }`) does not suppress an
 * unconditional bridge of the same shape.
 */
function bridgeSelectionKey(sel: SelectionNode): string {
  if (sel.kind === Kind.INLINE_FRAGMENT) {
    const on = sel.typeCondition?.name.value ?? '';
    const dirs = conditionalDirectiveKey(sel);
    return `...${on}${dirs}:{${sel.selectionSet.selections.map(bridgeSelectionKey).join(',')}}`;
  }
  if (sel.kind !== Kind.FIELD) {
    return '';
  }
  const dirs = conditionalDirectiveKey(sel);
  if (!sel.selectionSet?.selections.length) {
    return `${sel.name.value}${dirs}`;
  }
  return `${sel.name.value}${dirs}:{${sel.selectionSet.selections.map(bridgeSelectionKey).join(',')}}`;
}

/** Serialize skip/include directives so gated vs ungated shapes diverge. */
function conditionalDirectiveKey(sel: FieldNode | SelectionNode): string {
  const directives =
    sel.kind === Kind.FIELD ||
    sel.kind === Kind.INLINE_FRAGMENT ||
    sel.kind === Kind.FRAGMENT_SPREAD
      ? sel.directives
      : undefined;
  if (!directives?.length) {
    return '';
  }
  const parts: string[] = [];
  for (const d of directives) {
    if (d.name.value !== 'skip' && d.name.value !== 'include') {
      continue;
    }
    const args = (d.arguments ?? [])
      .map(a => `${a.name.value}:${print(a.value)}`)
      .sort()
      .join(',');
    parts.push(`@${d.name.value}(${args})`);
  }
  return parts.length ? parts.sort().join('') : '';
}

/**
 * Inject context-selection bridges onto the nearest `@context` provider
 * ancestor inside a client selection tree. Contextual fields themselves stay
 * in the tree so the planner can defer them to entity nodes.
 *
 * Example: `users { transactions { amount } }` where `amount` reads
 * `$userContext { currency }` becomes
 * `users { currency transactions { amount } }` so the root Fetch carries
 * the context value before the entity node for `amount`.
 */
export function injectContextBridgesIntoSelections(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  parentTypeName: string,
  selections: readonly SelectionNode[],
  fragments?: Record<string, FragmentDefinitionNode>,
): SelectionNode[] {
  const bridgesByProvider = new Map<string, Map<string, SelectionNode>>();

  function noteBridge(providerType: string, bridge: SelectionNode): void {
    let byName = bridgesByProvider.get(providerType);
    if (!byName) {
      byName = new Map();
      bridgesByProvider.set(providerType, byName);
    }
    const key = bridgeSelectionKey(bridge);
    const existing = byName.get(key);
    if (!existing) {
      byName.set(key, bridge);
      return;
    }
    // Merge nested selection sets when the same bridge path is noted twice.
    if (
      bridge.kind === Kind.FIELD &&
      existing.kind === Kind.FIELD &&
      bridge.selectionSet &&
      existing.selectionSet
    ) {
      byName.set(key, {
        ...existing,
        selectionSet: {
          kind: Kind.SELECTION_SET,
          selections: mergeBridgeFields(
            existing.selectionSet.selections,
            selectionNodesToBridgeFields(bridge.selectionSet.selections),
            fragments,
          ),
        },
      });
    }
  }

  function collect(
    typeName: string,
    sels: readonly SelectionNode[],
    ancestorTypes: string[],
    visitedFragments?: Set<string>,
  ): void {
    // `visited` is the active recursion stack only — the same named fragment
    // under a different ancestor path must be visited again so each path can
    // resolve its own context provider.
    const visited = visitedFragments ?? new Set<string>();
    for (const sel of sels) {
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const on = sel.typeCondition?.name.value ?? typeName;
        collect(on, sel.selectionSet.selections, [...ancestorTypes, on], visited);
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        if (!fragments || visited.has(sel.name.value)) {
          continue;
        }
        visited.add(sel.name.value);
        const frag = fragments[sel.name.value];
        if (!frag) {
          visited.delete(sel.name.value);
          continue;
        }
        const on = frag.typeCondition.name.value;
        collect(on, frag.selectionSet.selections, [...ancestorTypes, on], visited);
        visited.delete(sel.name.value);
        continue;
      }
      if (sel.kind !== Kind.FIELD || sel.name.value.startsWith('__')) {
        continue;
      }
      // Check every eligible owner: the first merge config may be computed /
      // selectionSet-only while a later owner carries contextArguments (or a
      // different context selection).
      for (const cfg of fieldConfigsWithContextArguments(stitchingInfo, typeName, sel.name.value)) {
        for (const ca of cfg.contextArguments!) {
          const providers = getContextProviders(schema, stitchingInfo, ca.context);
          let provider: string | undefined;
          for (let i = ancestorTypes.length - 1; i >= 0; i--) {
            if (typeMatchesContextProvider(schema, ancestorTypes[i]!, providers)) {
              provider = ancestorTypes[i];
              break;
            }
          }
          if (!provider && typeMatchesContextProvider(schema, typeName, providers)) {
            provider = typeName;
          }
          if (!provider) {
            continue;
          }
          for (const bridge of selectionStringToBridgeFields(ca.selection)) {
            // Abstract path (e.g. Account) matched via a concrete provider
            // (User): never inject User-only fields bare onto the interface.
            for (const adapted of adaptBridgeForAbstractProviderPath(
              schema,
              provider,
              providers,
              bridge,
            )) {
              noteBridge(provider, adapted);
            }
          }
        }
      }
      if (!sel.selectionSet) {
        continue;
      }
      const parentType = schema.getType(typeName);
      const field =
        parentType && (isObjectType(parentType) || isInterfaceType(parentType))
          ? parentType.getFields()[sel.name.value]
          : undefined;
      if (!field) {
        continue;
      }
      const returnType = getNamedType(field.type as GraphQLOutputType);
      collect(
        returnType.name,
        sel.selectionSet.selections,
        [...ancestorTypes, returnType.name],
        visited,
      );
    }
  }

  collect(parentTypeName, selections, [parentTypeName]);

  if (!bridgesByProvider.size) {
    return [...selections];
  }

  /**
   * @param enclosingOccupied Response keys already taken at this same GraphQL
   * object (siblings above nested fragments). Carried into recursive fragment
   * injects so a nested `... on User` cannot re-allocate `__mesh_ctx_currency`
   * that an enclosing sibling already owns. Not carried into field children
   * (those are a new object level).
   */
  function inject(
    typeName: string,
    sels: readonly SelectionNode[],
    enclosingOccupied?: ReadonlySet<string>,
  ): SelectionNode[] {
    // Response keys at this object level (including nested fragment fields) —
    // nested mergeBridgeFields must reserve against siblings so an enclosing
    // `__mesh_ctx_currency: id` is not reused inside `... on User { … }`.
    const levelOccupied = new Set<string>(enclosingOccupied ?? []);
    const levelUnaliased = new Set<string>();
    collectResponseKeyOccupancy(sels, levelOccupied, levelUnaliased, fragments);

    const next: SelectionNode[] = [];
    for (const sel of sels) {
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const on = sel.typeCondition?.name.value ?? typeName;
        next.push({
          ...sel,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: mergeBridgeFields(
              // Same object level — pass occupied keys through nested fragments.
              inject(on, sel.selectionSet.selections, levelOccupied),
              bridgesForOccurrence(on, sel.selectionSet.selections),
              fragments,
              levelOccupied,
            ),
          },
        });
        continue;
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        const frag = fragments?.[sel.name.value];
        if (!frag) {
          next.push(sel);
          continue;
        }
        // Expand to an inline fragment so provider bridges can be merged while
        // preserving the spread's type condition and directives.
        const on = frag.typeCondition.name.value;
        next.push({
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: frag.typeCondition,
          directives: sel.directives,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: mergeBridgeFields(
              inject(on, frag.selectionSet.selections, levelOccupied),
              bridgesForOccurrence(on, frag.selectionSet.selections),
              fragments,
              levelOccupied,
            ),
          },
        });
        continue;
      }
      if (sel.kind !== Kind.FIELD || !sel.selectionSet) {
        next.push(sel);
        continue;
      }
      const parentType = schema.getType(typeName);
      const field =
        parentType && (isObjectType(parentType) || isInterfaceType(parentType))
          ? parentType.getFields()[sel.name.value]
          : undefined;
      if (!field) {
        next.push(sel);
        continue;
      }
      const returnType = getNamedType(field.type as GraphQLOutputType);
      next.push({
        ...sel,
        selectionSet: {
          kind: Kind.SELECTION_SET,
          // New object level — do not inherit this level's occupied keys.
          selections: mergeBridgeFields(
            inject(returnType.name, sel.selectionSet.selections),
            bridgesForOccurrence(returnType.name, sel.selectionSet.selections),
            fragments,
          ),
        },
      });
    }
    return next;
  }

  /**
   * Bridges for one provider occurrence only. `buyer` and `reviewer` may both
   * be `User`, but only the occurrence that is the nearest provider for a
   * contextual descendant (e.g. buyer→transactions→amount) receives the bridge.
   */
  function bridgesForOccurrence(
    providerTypeName: string,
    occurrenceSels: readonly SelectionNode[],
  ): SelectionNode[] {
    const catalog = bridgesByProvider.get(providerTypeName);
    if (!catalog?.size) {
      return [];
    }
    const neededKeys = new Set<string>();
    const visit = (
      typeName: string,
      sels: readonly SelectionNode[],
      ancestors: string[],
      visitedFragments?: Set<string>,
    ): void => {
      const visited = visitedFragments ?? new Set<string>();
      for (const sel of sels) {
        if (sel.kind === Kind.INLINE_FRAGMENT) {
          const on = sel.typeCondition?.name.value ?? typeName;
          visit(on, sel.selectionSet.selections, [...ancestors, on], visited);
          continue;
        }
        if (sel.kind === Kind.FRAGMENT_SPREAD) {
          if (!fragments || visited.has(sel.name.value)) {
            continue;
          }
          visited.add(sel.name.value);
          const frag = fragments[sel.name.value];
          if (!frag) {
            visited.delete(sel.name.value);
            continue;
          }
          const on = frag.typeCondition.name.value;
          visit(on, frag.selectionSet.selections, [...ancestors, on], visited);
          visited.delete(sel.name.value);
          continue;
        }
        if (sel.kind !== Kind.FIELD || sel.name.value.startsWith('__')) {
          continue;
        }
        for (const cfg of fieldConfigsWithContextArguments(
          stitchingInfo,
          typeName,
          sel.name.value,
        )) {
          for (const ca of cfg.contextArguments!) {
            const providers = getContextProviders(schema, stitchingInfo, ca.context);
            let nearestIdx = -1;
            for (let i = ancestors.length - 1; i >= 0; i--) {
              if (typeMatchesContextProvider(schema, ancestors[i]!, providers)) {
                nearestIdx = i;
                break;
              }
            }
            // ancestors[0] is this occurrence; only inject when it is nearest.
            if (nearestIdx !== 0) {
              continue;
            }
            for (const bridge of selectionStringToBridgeFields(ca.selection)) {
              for (const adapted of adaptBridgeForAbstractProviderPath(
                schema,
                providerTypeName,
                providers,
                bridge,
              )) {
                neededKeys.add(bridgeSelectionKey(adapted));
              }
            }
          }
        }
        if (!sel.selectionSet) {
          continue;
        }
        const parentType = schema.getType(typeName);
        const field =
          parentType && (isObjectType(parentType) || isInterfaceType(parentType))
            ? parentType.getFields()[sel.name.value]
            : undefined;
        if (!field) {
          continue;
        }
        const returnType = getNamedType(field.type as GraphQLOutputType);
        visit(
          returnType.name,
          sel.selectionSet.selections,
          [...ancestors, returnType.name],
          visited,
        );
      }
    };
    visit(providerTypeName, occurrenceSels, [providerTypeName]);
    if (!neededKeys.size) {
      return [];
    }
    const out: SelectionNode[] = [];
    for (const [key, bridge] of catalog) {
      if (neededKeys.has(key)) {
        out.push(bridge);
      }
    }
    return out;
  }

  return mergeBridgeFields(
    inject(parentTypeName, selections),
    bridgesForOccurrence(parentTypeName, selections),
    fragments,
  );
}

/**
 * All distinct merge field configs that declare `contextArguments` for
 * `typeName.fieldName`, across every subschema (including entry-split clones).
 */
export function fieldConfigsWithContextArguments(
  stitchingInfo: StitchingInfo,
  typeName: string,
  fieldName: string,
): MergedFieldConfig[] {
  const out: MergedFieldConfig[] = [];
  const seen = new Set<string>();
  for (const [, sub] of stitchingInfo.subschemaMap) {
    const cfg = findMergeFieldConfig(stitchingInfo, sub, typeName, fieldName);
    if (!cfg?.contextArguments?.length) {
      continue;
    }
    // Deduplicate by serialized contextArguments identity.
    const key = JSON.stringify(
      cfg.contextArguments.map(ca => [ca.context, ca.name, ca.type, ca.selection]),
    );
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    out.push(cfg);
  }
  return out;
}

function fieldHasConditionalDirective(field: FieldNode): boolean {
  return selectionHasConditionalDirective(field);
}

function selectionHasConditionalDirective(sel: FieldNode | SelectionNode): boolean {
  const directives =
    sel.kind === Kind.FIELD ||
    sel.kind === Kind.INLINE_FRAGMENT ||
    sel.kind === Kind.FRAGMENT_SPREAD
      ? sel.directives
      : undefined;
  return (directives ?? []).some(d => d.name.value === 'skip' || d.name.value === 'include');
}

/** Response key a field contributes under GraphQL field-aliasing rules. */
function fieldResponseKey(field: FieldNode): string {
  return field.alias?.value ?? field.name.value;
}

/**
 * Bridge fields from context selections currently strip arguments; a client
 * field with arguments must not reuse that bridge (different runtime value).
 */
function fieldArgsMatchBridge(field: FieldNode, bridge: FieldNode): boolean {
  const fieldArgs = field.arguments ?? [];
  const bridgeArgs = bridge.arguments ?? [];
  if (fieldArgs.length !== bridgeArgs.length) {
    return false;
  }
  if (fieldArgs.length === 0) {
    return true;
  }
  const bridgeByName = new Map(bridgeArgs.map(a => [a.name.value, print(a.value)]));
  for (const a of fieldArgs) {
    if (bridgeByName.get(a.name.value) !== print(a.value)) {
      return false;
    }
  }
  return true;
}

/**
 * A field satisfies a bridge only when its response key equals the predicted
 * bridge ResponseKey (natural name or allocated `__mesh_ctx_*`), the schema
 * field name matches, arguments match, and it is unconditional.
 */
function fieldProvidesBridge(
  field: FieldNode,
  bridge: FieldNode,
  predictedResponseKey: string,
): boolean {
  if (field.name.value !== bridge.name.value || fieldHasConditionalDirective(field)) {
    return false;
  }
  if (fieldResponseKey(field) !== predictedResponseKey) {
    return false;
  }
  return fieldArgsMatchBridge(field, bridge);
}

/** Internal response-key prefix when a client field occupies the bridge key. */
export const CONTEXT_BRIDGE_ALIAS_PREFIX = '__mesh_ctx_';

/** First free `__mesh_ctx_<name>` / `__mesh_ctx_<name>_<n>` response key. */
function allocateBridgeAlias(fieldName: string, occupied: ReadonlySet<string>): string {
  const base = `${CONTEXT_BRIDGE_ALIAS_PREFIX}${fieldName}`;
  if (!occupied.has(base)) {
    return base;
  }
  let n = 1;
  while (occupied.has(`${base}_${n}`)) {
    n++;
  }
  return `${base}_${n}`;
}

/**
 * True when a flatten-path segment is the schema context key or the allocated
 * `__mesh_ctx_<key>` / `__mesh_ctx_<key>_<n>` bridge response key.
 */
export function pathSegmentMatchesContextKey(
  segment: string | number,
  contextKey: string,
): boolean {
  const s = String(segment);
  if (s === contextKey) {
    return true;
  }
  const base = `${CONTEXT_BRIDGE_ALIAS_PREFIX}${contextKey}`;
  if (s === base) {
    return true;
  }
  if (s.startsWith(`${base}_`)) {
    return /^\d+$/.test(s.slice(base.length + 1));
  }
  return false;
}

/**
 * Merge nested bridge children into an existing bridge-providing field.
 * Walks typed fragments only when merging children into a field that already
 * satisfied the predicted ResponseKey (caller verified satisfaction).
 */
function mergeNestedIntoBridgeProvider(
  selections: readonly SelectionNode[],
  bridge: FieldNode,
  predictedResponseKey: string,
  fragments?: Record<string, FragmentDefinitionNode>,
  enclosingConditional = false,
): SelectionNode[] | null {
  if (!bridge.selectionSet) {
    return null;
  }
  let found = false;
  const mapSels = (sels: readonly SelectionNode[], conditional: boolean): SelectionNode[] =>
    sels.map(sel => {
      if (
        sel.kind === Kind.FIELD &&
        !conditional &&
        fieldProvidesBridge(sel, bridge, predictedResponseKey)
      ) {
        found = true;
        return {
          ...sel,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: mergeBridgeFields(
              sel.selectionSet?.selections ?? [],
              selectionNodesToBridgeFields(bridge.selectionSet!.selections),
              fragments,
            ),
          },
        };
      }
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        return {
          ...sel,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: mapSels(
              sel.selectionSet.selections,
              conditional || selectionHasConditionalDirective(sel),
            ),
          },
        };
      }
      if (sel.kind === Kind.FRAGMENT_SPREAD && fragments) {
        const frag = fragments[sel.name.value];
        if (!frag) {
          return sel;
        }
        const expanded: SelectionNode = {
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: frag.typeCondition,
          directives: sel.directives,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: mapSels(
              frag.selectionSet.selections,
              conditional || selectionHasConditionalDirective(sel),
            ),
          },
        };
        return expanded;
      }
      return sel;
    });
  const mapped = mapSels(selections, enclosingConditional);
  return found ? mapped : null;
}

/**
 * True when selections contain a field whose response key equals the predicted
 * bridge key. Natural (unaliased) fields inside typed fragments do not count —
 * they may not cover every applicable provider. Prior `__mesh_ctx_*`
 * injections inside typed fragments do count so outer merge does not
 * double-inject.
 */
function selectionsProvideBridge(
  selections: readonly SelectionNode[],
  bridge: FieldNode,
  predictedResponseKey: string,
  fragments?: Record<string, FragmentDefinitionNode>,
  enclosingConditional = false,
): boolean {
  const predictedIsAlias = predictedResponseKey !== bridge.name.value;
  for (const sel of selections) {
    if (sel.kind === Kind.FIELD) {
      if (!enclosingConditional && fieldProvidesBridge(sel, bridge, predictedResponseKey)) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (sel.typeCondition != null && !predictedIsAlias) {
        // Narrowing + natural key: not a full-coverage provider.
        continue;
      }
      if (
        selectionsProvideBridge(
          sel.selectionSet.selections,
          bridge,
          predictedResponseKey,
          fragments,
          enclosingConditional || selectionHasConditionalDirective(sel),
        )
      ) {
        return true;
      }
      continue;
    }
    // Named fragment spreads always narrow by type condition.
    if (sel.kind === Kind.FRAGMENT_SPREAD && fragments && predictedIsAlias) {
      const frag = fragments[sel.name.value];
      if (
        frag &&
        selectionsProvideBridge(
          frag.selectionSet.selections,
          bridge,
          predictedResponseKey,
          fragments,
          enclosingConditional || selectionHasConditionalDirective(sel),
        )
      ) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Merge bridge fields into a selection set. An aliased client selection of the
 * same schema field (e.g. `localCurrency: currency` or a bare client
 * `__mesh_ctx_currency: currency`) does **not** satisfy the bridge unless its
 * response key equals the predicted ResponseKey. Conditional / typed-fragment
 * / argument-bearing fields also do not satisfy.
 * When the bridge response key is occupied by a different field
 * (`currency: id`), inject the bridge under `__mesh_ctx_<name>` instead.
 * `seedOccupied` carries enclosing sibling response keys so nested fragment
 * merges cannot reuse a client alias.
 */
function mergeBridgeFields(
  selections: readonly SelectionNode[],
  bridges: SelectionNode[],
  fragments?: Record<string, FragmentDefinitionNode>,
  seedOccupied?: Set<string>,
): SelectionNode[] {
  if (!bridges.length) {
    return [...selections];
  }
  const seenUnaliased = new Set<string>();
  const occupiedResponseKeys = seedOccupied ?? new Set<string>();
  const unconditionalOccupied = new Set<string>(seedOccupied);
  const seenFragmentKeys = new Set<string>();
  let out: SelectionNode[] = [];
  collectResponseKeyOccupancy(
    selections,
    occupiedResponseKeys,
    seenUnaliased,
    fragments,
    undefined,
    false,
    false,
    unconditionalOccupied,
  );
  // Snapshot of all occupied keys from the client (+ enclosing seed) before
  // typed-bridge interiors merge. Gated occupants (`currency: id @skip`) must
  // still reserve the key so interiors alias; sibling typed bridges that only
  // share a natural name under different type conditions remain compatible
  // because each interior is rewritten independently against this seed copy.
  const typedInteriorSeed = new Set(occupiedResponseKeys);
  for (const sel of selections) {
    // Only unconditional typed fragments whose interior unconditionally covers
    // the same shape (directives included via bridgeSelectionKey) satisfy a
    // typed bridge. Gated children (`currency @skip`) must not suppress an
    // unconditional `... on User { currency }` context bridge.
    if (
      sel.kind === Kind.INLINE_FRAGMENT &&
      sel.typeCondition &&
      !selectionHasConditionalDirective(sel)
    ) {
      seenFragmentKeys.add(bridgeSelectionKey(sel));
    }
    out.push(sel);
  }
  for (const b of bridges) {
    if (b.kind === Kind.INLINE_FRAGMENT) {
      const key = bridgeSelectionKey(b);
      if (!seenFragmentKeys.has(key)) {
        seenFragmentKeys.add(key);
        // Rewrite interior against full client/seed occupancy (copy) so a
        // sibling `currency: id` (even gated) forces `__mesh_ctx_currency`
        // inside the fragment, while sibling typed bridges stay independent.
        const interior = mergeBridgeFields(
          [],
          selectionNodesToBridgeFields(b.selectionSet.selections),
          fragments,
          new Set(typedInteriorSeed),
        );
        out.push({
          ...b,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: interior,
          },
        });
        // Field bridges later at this level still see these keys as occupied.
        collectResponseKeyOccupancy(
          interior,
          occupiedResponseKeys,
          new Set(),
          fragments,
          undefined,
          selectionHasConditionalDirective(b),
          b.typeCondition != null,
          unconditionalOccupied,
        );
      }
      continue;
    }
    if (b.kind !== Kind.FIELD) {
      out.push(b);
      continue;
    }
    // Unconditional unaliased same-name field can supply the bridge; any other
    // occupant of the response key (including gated `currency: id @skip`)
    // forces an alias for field-merge validity.
    const predictedKey = seenUnaliased.has(b.name.value)
      ? b.name.value
      : !occupiedResponseKeys.has(b.name.value)
        ? b.name.value
        : allocateBridgeAlias(b.name.value, occupiedResponseKeys);

    // Satisfied only when a field's response key equals the predicted key
    // (covers unaliased reuse and prior nested `__mesh_ctx_*` injection).
    if (selectionsProvideBridge(out, b, predictedKey, fragments)) {
      if (b.selectionSet) {
        const merged = mergeNestedIntoBridgeProvider(out, b, predictedKey, fragments);
        if (merged) {
          out = merged;
        } else {
          // Narrowed/fragment-only provider: inject sibling so children are
          // still requested — GraphQL merges same-key selections.
          const sibling: FieldNode =
            predictedKey === b.name.value
              ? b
              : { ...b, alias: { kind: Kind.NAME, value: predictedKey } };
          out.push(sibling);
          occupiedResponseKeys.add(predictedKey);
          unconditionalOccupied.add(predictedKey);
          typedInteriorSeed.add(predictedKey);
          if (predictedKey === b.name.value) {
            seenUnaliased.add(b.name.value);
          }
        }
      }
      continue;
    }
    if (predictedKey !== b.name.value) {
      const aliased: FieldNode = {
        ...b,
        alias: { kind: Kind.NAME, value: predictedKey },
      };
      occupiedResponseKeys.add(predictedKey);
      unconditionalOccupied.add(predictedKey);
      typedInteriorSeed.add(predictedKey);
      out.push(aliased);
      continue;
    }
    seenUnaliased.add(b.name.value);
    occupiedResponseKeys.add(b.name.value);
    unconditionalOccupied.add(b.name.value);
    typedInteriorSeed.add(b.name.value);
    out.push(b);
  }
  return out;
}

/**
 * Read a context value from an ancestor object using rewrite path segments.
 * Returns `null` when the path does not apply (Federation sends null).
 */
export function readContextValue(
  ancestor: unknown,
  selectionPath: StitchContextPathSegment[],
  schema: GraphQLSchema,
): unknown {
  return selectAlongPath(ancestor, selectionPath, 0, schema);
}

/**
 * Nearest context-provider ancestor for a located entity. Prefers walking
 * `providerTypeNames` from the entity toward the root so multi-path Fetches
 * with different provider depths still resolve correctly; falls back to
 * `parentDepth` when providers are unknown.
 */
export function resolveContextAncestor(
  entity: Record<string, any>,
  ancestors: ReadonlyArray<Record<string, any>>,
  ca: Pick<StitchContextArgument, 'parentDepth' | 'providerTypeNames'>,
  schema: GraphQLSchema,
): Record<string, any> | undefined {
  const providers = ca.providerTypeNames ?? [];
  if (providers.length) {
    for (let d = 0; d <= ancestors.length; d++) {
      const ancestor = d === 0 ? entity : ancestors[ancestors.length - d];
      if (ancestor == null || typeof ancestor !== 'object') {
        continue;
      }
      const typename = (ancestor as Record<string, unknown>).__typename;
      if (typeof typename !== 'string') {
        continue;
      }
      if (providers.some(p => typename === p || typenameSatisfies(schema, typename, p))) {
        return ancestor as Record<string, any>;
      }
    }
    // Declared providers but none matched (e.g. non-provider concrete on the
    // same abstract path) — do not fall back to parentDepth.
    return undefined;
  }
  if (ca.parentDepth === 0) {
    return entity;
  }
  return ancestors[ancestors.length - ca.parentDepth];
}

function selectAlongPath(
  value: unknown,
  path: StitchContextPathSegment[],
  index: number,
  schema: GraphQLSchema,
): unknown {
  if (index >= path.length) {
    return value;
  }
  if (value == null) {
    return null;
  }
  if (Array.isArray(value)) {
    return value.map(item => selectAlongPath(item, path, index, schema) ?? null);
  }
  if (typeof value !== 'object') {
    return null;
  }
  const segment = path[index]!;
  if ('Alternatives' in segment) {
    // Try each type-conditioned branch; first matching typename wins.
    for (const alt of segment.Alternatives) {
      if (!alt.length) {
        continue;
      }
      const head = alt[0]!;
      if ('TypenameEquals' in head) {
        const typename = (value as Record<string, unknown>).__typename;
        if (typeof typename !== 'string') {
          continue;
        }
        const matches = head.TypenameEquals.some(cond => typenameSatisfies(schema, typename, cond));
        if (!matches) {
          continue;
        }
        return selectAlongPath(value, [...alt.slice(1), ...path.slice(index + 1)], 0, schema);
      }
      return selectAlongPath(value, [...alt, ...path.slice(index + 1)], 0, schema);
    }
    return null;
  }
  if ('TypenameEquals' in segment) {
    const typename = (value as Record<string, unknown>).__typename;
    if (typeof typename !== 'string') {
      return null;
    }
    const matches = segment.TypenameEquals.some(cond => typenameSatisfies(schema, typename, cond));
    if (!matches) {
      return null;
    }
    return selectAlongPath(value, path, index + 1, schema);
  }
  const record = value as Record<string, unknown>;
  // Exact ResponseKey stamped during plan rewrite (natural key or allocated
  // bridge alias). Prefer it exclusively when present so a client
  // `__mesh_ctx_currency: id` cannot shadow an unaliased `currency` bridge,
  // and `__mesh_ctx_currency_1` cannot shadow allocated `_2`.
  if (segment.ResponseKey != null) {
    if (Object.hasOwn(record, segment.ResponseKey)) {
      return selectAlongPath(record[segment.ResponseKey], path, index + 1, schema);
    }
    return null;
  }
  // Paths without ResponseKey (unit tests / legacy): bare bridge then Key.
  const bridgedKey = `${CONTEXT_BRIDGE_ALIAS_PREFIX}${segment.Key}`;
  if (Object.hasOwn(record, bridgedKey)) {
    return selectAlongPath(record[bridgedKey], path, index + 1, schema);
  }
  if (Object.hasOwn(record, segment.Key)) {
    return selectAlongPath(record[segment.Key], path, index + 1, schema);
  }
  return null;
}

function typenameSatisfies(schema: GraphQLSchema, typename: string, condition: string): boolean {
  if (typename === condition) {
    return true;
  }
  const condType = schema.getType(condition);
  if (!condType || !isAbstractType(condType)) {
    return false;
  }
  const runtime = schema.getType(typename);
  if (!runtime || !isObjectType(runtime)) {
    return false;
  }
  return schema.isSubType(condType, runtime);
}

/**
 * Stable stringify for grouping context value tuples (order-sensitive arrays).
 */
export function stableStringifyContext(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const record = v as Record<string, unknown>;
      // Null prototype so an own `__proto__` JSON member is preserved as a
      // real key instead of mutating Object.prototype during assignment.
      const sorted: Record<string, unknown> = Object.create(null);
      for (const k of Object.keys(record).sort()) {
        sorted[k] = record[k];
      }
      return sorted;
    }
    return v;
  });
}
