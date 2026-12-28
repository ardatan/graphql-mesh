import {
  doTypesOverlap,
  getNamedType,
  getNullableType,
  GraphQLError,
  isAbstractType,
  isCompositeType,
  isInterfaceType,
  isLeafType,
  isListType,
  isNullableType,
  isObjectType,
  isUnionType,
  Kind,
  print,
  visit,
  visitWithTypeInfo,
  type ASTNode,
  type DirectiveNode,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLSchema,
  type GraphQLType,
  type InlineFragmentNode,
  type OperationDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
  type TypeInfo,
  type VariableDefinitionNode,
} from 'graphql';
import { CRITICAL_ERROR } from '@graphql-tools/executor';
import {
  getDefinedRootType,
  implementsAbstractType,
  memoize2,
  type ASTVisitorKeyMap,
  type ExecutionRequest,
} from '@graphql-tools/utils';
import { getCoercedVariableValues } from './getCoercedVariableValues.js';
import { getDocumentMetadata } from './getDocumentMetadata.js';
import { getTypeInfo, getTypeInfoWithType } from './getTypeInfo.js';
import { handleOverrideByDelegation } from './handleOverrideByDelegation.js';
import { type Subschema } from './Subschema.js';
import { type DelegationContext, type StitchingInfo } from './types.js';

function finalizeGatewayDocument<TContext>(
  targetSchema: GraphQLSchema,
  originalDocument: DocumentNode,
  fragments: FragmentDefinitionNode[],
  operations: OperationDefinitionNode[],
  onOverlappingAliases: () => void,
  delegationContext: DelegationContext<TContext>,
) {
  let usedVariables: Array<string> = [];
  let usedFragments: Array<string> = [];
  const newOperations: Array<OperationDefinitionNode> = [];
  let newFragments: Array<FragmentDefinitionNode> = [];

  const validFragments: Array<FragmentDefinitionNode> = [];
  const validFragmentsWithType: Record<string, GraphQLNamedType> = Object.create(null);
  for (const fragment of fragments) {
    if (fragment.selectionSet.selections.length === 0) {
      continue;
    }
    const typeName = fragment.typeCondition.name.value;
    const type = targetSchema.getType(typeName);
    if (type != null) {
      validFragments.push(fragment);
      validFragmentsWithType[fragment.name.value] = type;
    }
  }

  const getProvidedSelections = createProvidedSelectionsGetter(originalDocument, delegationContext);
  let fragmentSet = Object.create(null);
  let selectionCnt = 0;

  for (const operation of operations) {
    const type = getDefinedRootType(targetSchema, operation.operation);

    const {
      selectionSet,
      usedFragments: operationUsedFragments,
      usedVariables: operationUsedVariables,
    } = finalizeSelectionSet(
      targetSchema,
      type,
      validFragmentsWithType,
      operation.selectionSet,
      onOverlappingAliases,
      delegationContext,
      validFragments,
      getProvidedSelections,
    );

    usedFragments = union(usedFragments, operationUsedFragments);

    const {
      usedVariables: collectedUsedVariables,
      newFragments: collectedNewFragments,
      fragmentSet: collectedFragmentSet,
    } = collectFragmentVariables(
      targetSchema,
      fragmentSet,
      validFragments,
      validFragmentsWithType,
      usedFragments,
      onOverlappingAliases,
      delegationContext,
      getProvidedSelections,
    );
    const operationOrFragmentVariables = union(operationUsedVariables, collectedUsedVariables);
    usedVariables = union(usedVariables, operationOrFragmentVariables);
    // Accumulate fragments across operations; do not replace earlier ones.
    newFragments = [...newFragments, ...collectedNewFragments];
    fragmentSet = collectedFragmentSet;

    const variableDefinitions: VariableDefinitionNode[] = [];

    const variableDefsByName = new Map(
      operation.variableDefinitions?.map(varDef => [varDef.variable.name.value, varDef]),
    );
    for (const variableName of operationOrFragmentVariables) {
      const variableDef = variableDefsByName.get(variableName);
      if (variableDef != null) {
        variableDefinitions.push(variableDef);
      }
    }

    // Prevent unnecessary __typename in Subscription
    if (operation.operation === 'subscription') {
      selectionSet.selections = selectionSet.selections.filter(
        (selection: SelectionNode) =>
          selection.kind !== Kind.FIELD || selection.name.value !== '__typename',
      );
    }

    // Do not add the operation if it only asks for __typename
    if (
      selectionSet.selections.length === 1 &&
      selectionSet.selections[0] &&
      selectionSet.selections[0].kind === Kind.FIELD &&
      selectionSet.selections[0].name.value === '__typename'
    ) {
      continue;
    }

    selectionCnt += selectionSet.selections.length;

    newOperations.push({
      kind: Kind.OPERATION_DEFINITION,
      operation: operation.operation,
      name: operation.name,
      directives: operation.directives,
      variableDefinitions,
      selectionSet,
    });
  }

  if (!newOperations.length || selectionCnt === 0) {
    throw new GraphQLError(
      'Failed to create a gateway request. The request must contain at least one operation.',
      {
        extensions: {
          [CRITICAL_ERROR]: true,
        },
      },
    );
  }

  const includedFragmentNames = new Set(newFragments.map(f => f.name.value));
  const hasDroppedFragments = includedFragmentNames.size < usedFragments.length;

  let newDocument: DocumentNode = {
    kind: Kind.DOCUMENT,
    definitions: [...newOperations, ...newFragments],
  };

  // strip dangling fragment spreads that point to fragments that were dropped
  // because all their fields are @external in the target subgraph.
  if (hasDroppedFragments) {
    const ops = newDocument.definitions.filter(
      (d): d is OperationDefinitionNode => d.kind === Kind.OPERATION_DEFINITION,
    );
    const frags = newDocument.definitions.filter(
      (d): d is FragmentDefinitionNode => d.kind === Kind.FRAGMENT_DEFINITION,
    );
    const cleaned = removeDeadFragmentSpreads(ops, frags, includedFragmentNames);
    newDocument = {
      kind: Kind.DOCUMENT,
      definitions: [...cleaned.operations, ...cleaned.fragments],
    };
  }

  return {
    usedVariables,
    newDocument,
  };
}

export function finalizeGatewayRequest<TContext>(
  originalRequest: ExecutionRequest,
  delegationContext: DelegationContext<TContext>,
  onOverlappingAliases: () => void,
): ExecutionRequest {
  const { operations, fragments } = getDocumentMetadata(originalRequest.document);
  const { targetSchema } = delegationContext;

  const { usedVariables, newDocument } = finalizeGatewayDocument(
    targetSchema,
    originalRequest.document,
    fragments,
    operations,
    onOverlappingAliases,
    delegationContext,
  );

  const newVariables: Record<string, any> = {};
  const outerVariables = getCoercedVariableValues(delegationContext.info?.variableValues);

  for (const varName of usedVariables) {
    // Explicit request variables (including null) take precedence over resolve-info values.
    if (
      originalRequest.variables != null &&
      Object.prototype.hasOwnProperty.call(originalRequest.variables, varName)
    ) {
      newVariables[varName] = originalRequest.variables[varName];
    } else if (
      outerVariables != null &&
      Object.prototype.hasOwnProperty.call(outerVariables, varName)
    ) {
      newVariables[varName] = outerVariables[varName];
    }
  }

  return {
    ...originalRequest,
    document: newDocument,
    variables: newVariables,
  };
}

function removeDeadFragmentSpreads(
  operations: OperationDefinitionNode[],
  fragments: FragmentDefinitionNode[],
  included: Set<string>,
): { operations: OperationDefinitionNode[]; fragments: FragmentDefinitionNode[] } {
  function cleanSelections(
    selections: readonly SelectionNode[],
    live: Set<string>,
  ): SelectionNode[] {
    const out: SelectionNode[] = [];
    for (const sel of selections) {
      if (sel.kind === Kind.FRAGMENT_SPREAD) {
        if (live.has(sel.name.value)) {
          out.push(sel);
        }
        // drop spreads referencing dropped (empty) fragments
      } else if (
        (sel.kind === Kind.FIELD || sel.kind === Kind.INLINE_FRAGMENT) &&
        sel.selectionSet
      ) {
        const cleaned = cleanSelections(sel.selectionSet.selections, live);
        if (cleaned.length === 0 && sel.kind === Kind.INLINE_FRAGMENT) {
          // inline fragment became empty, drop it
          continue;
        }
        if (cleaned.length === 0 && sel.kind === Kind.FIELD) {
          // composite field with no remaining selections, drop it
          continue;
        }
        out.push(
          cleaned === sel.selectionSet.selections
            ? sel
            : {
                ...sel,
                selectionSet: {
                  kind: Kind.SELECTION_SET,
                  selections: cleaned,
                },
              },
        );
      } else {
        out.push(sel);
      }
    }
    return out;
  }

  // Iteratively drop fragments that have no valid selections after pruning
  // spreads to missing/empty targets, then re-prune until stable.
  let live = new Set(included);
  let currentFrags = fragments.filter(f => live.has(f.name.value));
  let changed = true;
  while (changed) {
    changed = false;
    const nextFrags: FragmentDefinitionNode[] = [];
    const nextLive = new Set<string>();
    for (const frag of currentFrags) {
      const cleanedSelections = cleanSelections(frag.selectionSet.selections, live);
      if (cleanedSelections.length === 0) {
        changed = true;
        continue;
      }
      nextLive.add(frag.name.value);
      nextFrags.push(
        cleanedSelections === frag.selectionSet.selections
          ? frag
          : {
              ...frag,
              selectionSet: {
                kind: Kind.SELECTION_SET,
                selections: cleanedSelections,
              },
            },
      );
    }
    if (nextLive.size !== live.size) {
      changed = true;
    }
    live = nextLive;
    currentFrags = nextFrags;
  }

  const cleanedOps = operations.map(op => ({
    ...op,
    selectionSet: {
      ...op.selectionSet,
      selections: cleanSelections(op.selectionSet.selections, live),
    },
  }));

  return { operations: cleanedOps, fragments: currentFrags };
}

function isTypeNameField(selection: SelectionNode): boolean {
  return selection.kind === Kind.FIELD && !selection.alias && selection.name.value === '__typename';
}

/**
 * Resolve `providedSelectionsByField` for a subschema. Prefer object identity;
 * fall back to matching `subschema.name` so clone / transform wrappers still
 * re-inject `@provides` fields (circular-reference-interface Book.price).
 */
function getProvidedSelectionsByField(
  typeConfig: StitchingInfo['mergedTypes'][string] | undefined,
  subschema: Subschema,
): Record<string, SelectionSetNode> | undefined {
  const map = typeConfig?.providedSelectionsByField;
  if (!map) {
    return undefined;
  }
  const direct = map.get(subschema);
  if (direct) {
    return direct;
  }
  if (!subschema.name) {
    return undefined;
  }
  for (const [key, value] of map) {
    if (key.name === subschema.name) {
      return value;
    }
  }
  return undefined;
}

function subschemaHasProvidedSelectionsImpl(
  stitchingInfo: StitchingInfo,
  subschema: Subschema,
): boolean {
  const mergedTypes = stitchingInfo.mergedTypes;
  if (!mergedTypes) {
    return false;
  }
  for (const typeConfig of Object.values(mergedTypes)) {
    if (getProvidedSelectionsByField(typeConfig, subschema) != null) {
      return true;
    }
  }
  return false;
}

// Memoized because both `stitchingInfo` and `subschema` are stable for the
// lifetime of a stitched schema, so this is effectively a one-time scan per
// (schema, subschema) pair instead of per delegation.
const subschemaHasProvidedSelections = memoize2(subschemaHasProvidedSelectionsImpl);

/**
 * The part of a field's selection set that the subgraph returns only through
 * `@provides`, so its schema does not have it and the filter would drop it.
 */
type GetProvidedSelections = (
  parentTypeName: string,
  fieldNode: FieldNode,
) => readonly SelectionNode[];

function createProvidedSelectionsGetter(
  document: DocumentNode,
  delegationContext: DelegationContext<any>,
): GetProvidedSelections | undefined {
  const stitchingInfo = delegationContext.info?.schema?.extensions?.stitchingInfo as
    StitchingInfo | undefined;
  const subschema = delegationContext.subschema as Subschema;
  if (stitchingInfo == null || !subschemaHasProvidedSelections(stitchingInfo, subschema)) {
    return undefined;
  }
  const { targetSchema } = delegationContext;
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }
  return (parentTypeName, fieldNode) => {
    const provided = getProvidedSelectionsByField(
      stitchingInfo.mergedTypes?.[parentTypeName],
      subschema,
    )?.[fieldNode.name.value];
    if (!provided) {
      return [];
    }
    const parentType = targetSchema.getType(parentTypeName);
    const field =
      isObjectType(parentType) || isInterfaceType(parentType)
        ? parentType.getFields()[fieldNode.name.value]
        : undefined;
    return removeUnusableSelections(
      intersectProvidedSelections(
        provided.selections,
        fieldNode.selectionSet,
        fragments,
        targetSchema,
      ),
      field && getNamedType(field.type).name,
      delegationContext,
    );
  };
}

/**
 * Returns the subset of `@provides` selections that the client actually
 * requested here. `@provides` only allows the providing subgraph to
 * resolve the listed fields; it does NOT mean the gateway should fetch all of
 * them on every visit. We therefore intersect with the original (pre-filter)
 * selection set so that fields the client never asked for are not pulled in.
 *
 * We return the original field nodes (preserving aliases and arguments) so the
 * subgraph response can be matched back to the user's request. Inline fragment
 * and fragment-spread wrappers that carry directives such as `@include` /
 * `@skip` are preserved so client-supplied conditions are still honored.
 */
function intersectProvidedSelections(
  providedSelections: readonly SelectionNode[],
  originalSelectionSet: SelectionSetNode | undefined,
  fragments: Map<string, FragmentDefinitionNode>,
  schema: GraphQLSchema,
): SelectionNode[] {
  if (!originalSelectionSet) {
    return [];
  }
  const providedFieldsByName = new Map<string, Extract<SelectionNode, { kind: 'Field' }>>();
  const otherProvided: SelectionNode[] = [];
  for (const provided of providedSelections) {
    if (provided.kind === Kind.FIELD) {
      providedFieldsByName.set(provided.name.value, provided);
    } else {
      // Inline/fragment spreads in `@provides` are uncommon; if encountered we
      // keep them as-is to match the previous behavior for those edge cases.
      otherProvided.push(provided);
    }
  }
  const result: SelectionNode[] = [];
  collectMatchingOriginalSelections(
    originalSelectionSet,
    providedFieldsByName,
    fragments,
    new Set<string>(),
    new Set<string>(),
    result,
    { schema, types: undefined, typeName: undefined, branches: new Map() },
  );
  return [...result, ...otherProvided];
}

/**
 * Drops fields that an override routes to another subgraph, and fragments that
 * can never match. Planning turns `... on Item { ... on Toy { id } }` into one
 * fragment for each type of `Item`, which leaves `... on Book { ... on Toy { id } }`.
 * The same holds for a fragment on a type that the subgraph does not have.
 * A subgraph rejects the whole request because of that. The gateway handles
 * `@defer` and `@stream` itself for a subgraph that did not opt in, so the
 * fields are requested without them.
 */
function removeUnusableSelections(
  selections: readonly SelectionNode[],
  parentTypeName: string | undefined,
  delegationContext: DelegationContext<any>,
): readonly SelectionNode[] {
  const { targetSchema } = delegationContext;
  const parentType = parentTypeName ? targetSchema.getType(parentTypeName) : undefined;
  return selections.flatMap<SelectionNode>(selection => {
    if (
      selection.kind === Kind.FIELD &&
      parentTypeName &&
      isOverridden(delegationContext, parentTypeName, selection.name.value)
    ) {
      return [];
    }
    if (selection.kind === Kind.FRAGMENT_SPREAD) {
      return selection;
    }
    const directives = shouldForwardDefer(delegationContext)
      ? selection.directives
      : selection.directives?.filter(
          ({ name }) => name.value !== 'defer' && name.value !== 'stream',
        );
    if (!selection.selectionSet) {
      return { ...selection, directives };
    }
    let typeName: string | undefined;
    if (selection.kind === Kind.FIELD) {
      const field =
        isObjectType(parentType) || isInterfaceType(parentType)
          ? parentType.getFields()[selection.name.value]
          : undefined;
      typeName = field && getNamedType(field.type).name;
    } else {
      typeName = selection.typeCondition?.name.value ?? parentTypeName;
      const type = typeName ? targetSchema.getType(typeName) : undefined;
      if (selection.typeCondition && type == null) {
        return [];
      }
      if (
        isCompositeType(parentType) &&
        isCompositeType(type) &&
        !doTypesOverlap(targetSchema, parentType, type)
      ) {
        return [];
      }
    }
    const inner = removeUnusableSelections(
      selection.selectionSet.selections,
      typeName,
      delegationContext,
    );
    return inner.length
      ? {
          ...selection,
          directives,
          selectionSet: { ...selection.selectionSet, selections: inner },
        }
      : [];
  });
}

/** Whether an override routes this field to another subgraph for the current request. */
function isOverridden(
  { context, info, subschemaConfig }: DelegationContext<any>,
  parentTypeName: string,
  fieldName: string,
): boolean {
  const override = subschemaConfig?.merge?.[parentTypeName]?.fields?.[fieldName]?.override;
  return (
    override != null &&
    context != null &&
    info != null &&
    !handleOverrideByDelegation(info, context, override)
  );
}

/** The type branch that provided fields are being collected for. */
type ProvidedFragmentScope = {
  schema: GraphQLSchema;
  /** The object types this branch applies to, when a fragment condition limits them. */
  types: ReadonlySet<string> | undefined;
  /** The type condition of the wrapper around this branch. */
  typeName: string | undefined;
  /** The branch for each type condition of the named fragments selected here. */
  branches: Map<
    string,
    {
      scope: ProvidedFragmentScope;
      fields: Set<string>;
      seen: Set<string>;
      selections: SelectionNode[];
    }
  >;
};

function objectTypesOf(schema: GraphQLSchema, typeName: string): Set<string> {
  const type = schema.getType(typeName);
  return new Set(
    isAbstractType(type) ? schema.getPossibleTypes(type).map(({ name }) => name) : [typeName],
  );
}

function narrowScope(
  scope: ProvidedFragmentScope,
  typeName: string | undefined,
): ProvidedFragmentScope {
  let types = scope.types;
  if (typeName != null) {
    const own = objectTypesOf(scope.schema, typeName);
    types = types == null ? own : new Set([...own].filter(name => types!.has(name)));
  }
  return {
    schema: scope.schema,
    types,
    typeName: typeName ?? scope.typeName,
    branches: new Map(),
  };
}

/** Whether the fields of a fragment on `typeName` can be selected inside a wrapper on `outer`. */
function fitsInside(schema: GraphQLSchema, typeName: string, outer: string | undefined): boolean {
  if (typeName === outer) {
    return true;
  }
  const type = schema.getType(typeName);
  const outerType = outer == null ? undefined : schema.getType(outer);
  return (
    isAbstractType(type) &&
    (isObjectType(outerType) || isInterfaceType(outerType)) &&
    schema.isSubType(type, outerType)
  );
}

function collectMatchingOriginalSelections(
  selectionSet: SelectionSetNode,
  providedFieldsByName: Map<string, Extract<SelectionNode, { kind: 'Field' }>>,
  fragments: Map<string, FragmentDefinitionNode>,
  seenFieldNames: Set<string>,
  seenFragmentNames: Set<string>,
  result: SelectionNode[],
  scope: ProvidedFragmentScope,
): void {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      const provided = providedFieldsByName.get(sel.name.value);
      if (!provided) {
        continue;
      }
      // The same leaf under other directives, and the same field with other
      // sub-selections, are not duplicates.
      if (!sel.selectionSet) {
        const dedupKey = [
          sel.alias?.value ?? sel.name.value,
          ...(sel.directives ?? []).map(directive => print(directive)),
        ].join(' ');
        if (seenFieldNames.has(dedupKey)) {
          continue;
        }
        seenFieldNames.add(dedupKey);
      }
      if (provided.selectionSet && sel.selectionSet) {
        const nested = intersectProvidedSelections(
          provided.selectionSet.selections,
          sel.selectionSet,
          fragments,
          scope.schema,
        );
        if (!nested.length) {
          continue;
        }
        result.push({
          ...sel,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: nested,
          },
        });
      } else {
        // Re-add the user's original field (with alias and arguments) so the
        // subgraph response can be merged back into the gateway response.
        result.push(sel);
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
      // Wrappers that carry conditional directives (`@include` / `@skip`) or a
      // type condition that narrows the parent type must be preserved so that
      // the providing subgraph can still honor the client's conditions.
      const hasDirectives = (sel.directives?.length ?? 0) > 0;
      const hasTypeCondition = sel.typeCondition != null;
      if (hasDirectives || hasTypeCondition) {
        const inner: SelectionNode[] = [];
        collectMatchingOriginalSelections(
          sel.selectionSet,
          providedFieldsByName,
          fragments,
          new Set<string>(),
          new Set<string>(),
          inner,
          narrowScope(scope, sel.typeCondition?.name.value),
        );
        if (inner.length === 0) {
          continue;
        }
        result.push({
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: sel.typeCondition,
          directives: sel.directives,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: inner,
          },
        });
      } else {
        // Untyped, undirected inline fragment - safe to flatten into the
        // surrounding selection set so dedup still applies.
        collectMatchingOriginalSelections(
          sel.selectionSet,
          providedFieldsByName,
          fragments,
          seenFieldNames,
          seenFragmentNames,
          result,
          scope,
        );
      }
    } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const fragmentDef = fragments.get(sel.name.value);
      if (!fragmentDef) {
        continue;
      }
      const hasSpreadDirectives = (sel.directives?.length ?? 0) > 0;
      const hasFragmentDirectives = (fragmentDef.directives?.length ?? 0) > 0;
      if (hasSpreadDirectives || hasFragmentDirectives) {
        // Preserve the spread (rewritten as an inline fragment) so its
        // directives - or the fragment definition's directives - continue to
        // gate the injected selections.
        const inner: SelectionNode[] = [];
        collectMatchingOriginalSelections(
          fragmentDef.selectionSet,
          providedFieldsByName,
          fragments,
          new Set<string>(),
          new Set<string>(),
          inner,
          narrowScope(scope, fragmentDef.typeCondition.name.value),
        );
        if (inner.length === 0) {
          continue;
        }
        const combinedDirectives = [...(sel.directives ?? []), ...(fragmentDef.directives ?? [])];
        result.push({
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: fragmentDef.typeCondition,
          directives: combinedDirectives.length > 0 ? combinedDirectives : undefined,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: inner,
          },
        });
      } else {
        // Always retain the fragment's type condition as an inline fragment so
        // provided fields are requested only on the applicable concrete type,
        // even when the spread carries no directives.
        const name = sel.name.value;
        if (seenFragmentNames.has(name)) {
          continue;
        }
        seenFragmentNames.add(name);
        const typeName = fragmentDef.typeCondition.name.value;
        const branch = narrowScope(scope, typeName);
        const types = branch.types!;
        if (!types.size && scope.types?.size) {
          continue;
        }
        if (
          scope.types != null &&
          types.size === scope.types.size &&
          fitsInside(scope.schema, typeName, scope.typeName)
        ) {
          // The fragment does not narrow the types around it, so its fields join those.
          collectMatchingOriginalSelections(
            fragmentDef.selectionSet,
            providedFieldsByName,
            fragments,
            seenFieldNames,
            seenFragmentNames,
            result,
            scope,
          );
          continue;
        }
        // Fragments on the same type share one branch.
        const key = typeName;
        let shared = scope.branches.get(key);
        if (shared == null) {
          shared = { scope: branch, fields: new Set(), seen: new Set(), selections: [] };
          scope.branches.set(key, shared);
        }
        if (shared.seen.has(name)) {
          continue;
        }
        shared.seen.add(name);
        const wasEmpty = !shared.selections.length;
        collectMatchingOriginalSelections(
          fragmentDef.selectionSet,
          providedFieldsByName,
          fragments,
          shared.fields,
          shared.seen,
          shared.selections,
          shared.scope,
        );
        if (wasEmpty && shared.selections.length) {
          result.push({
            kind: Kind.INLINE_FRAGMENT,
            typeCondition: fragmentDef.typeCondition,
            selectionSet: { kind: Kind.SELECTION_SET, selections: shared.selections },
          });
        }
      }
    }
  }
}

/**
 * True when a fragment that always applies to `typeName` selects `__typename`. Fragments lose
 * their own `__typename`, so the selection set around them has to ask for it.
 */
function fragmentsSelectTypename(
  selections: readonly SelectionNode[],
  typeName: string,
  /** Results by type and fragment, so that each level does not read all levels below it again. */
  known: Map<string, Map<SelectionSetNode, boolean>>,
): boolean {
  const fragments = alwaysAppliedFragments(selections, typeName);
  if (fragments == null) {
    return false;
  }
  let knownForType = known.get(typeName);
  if (knownForType == null) {
    knownForType = new Map();
    known.set(typeName, knownForType);
  }
  // A list instead of recursion, because deep nesting would overflow the call stack.
  const pending = [...fragments];
  while (pending.length) {
    const fragment = pending[pending.length - 1]!;
    if (knownForType.has(fragment)) {
      pending.pop();
      continue;
    }
    if (fragment.selections.some(isTypeNameField)) {
      knownForType.set(fragment, true);
      continue;
    }
    const nested = alwaysAppliedFragments(fragment.selections, typeName) ?? [];
    const unknown = nested.filter(selectionSet => !knownForType.has(selectionSet));
    if (unknown.length) {
      for (const selectionSet of unknown) {
        pending.push(selectionSet);
      }
    } else {
      knownForType.set(
        fragment,
        nested.some(selectionSet => knownForType.get(selectionSet)),
      );
    }
  }
  return fragments.some(selectionSet => knownForType.get(selectionSet));
}

function alwaysAppliedFragments(
  selections: readonly SelectionNode[],
  typeName: string,
): SelectionSetNode[] | undefined {
  let fragments: SelectionSetNode[] | undefined;
  for (const selection of selections) {
    if (
      selection.kind === Kind.INLINE_FRAGMENT &&
      (selection.typeCondition == null || selection.typeCondition.name.value === typeName)
    ) {
      (fragments ??= []).push(selection.selectionSet);
    }
  }
  return fragments;
}

function filterTypenameFields(selections: readonly SelectionNode[]): {
  hasTypeNameField: boolean;
  selections: SelectionNode[];
} {
  let hasTypeNameField = false;
  const filteredSelections = selections.filter(selection => {
    if (isTypeNameField(selection)) {
      hasTypeNameField = true;
      return false;
    }
    return true;
  });
  return {
    hasTypeNameField,
    selections: filteredSelections,
  };
}

function collectFragmentVariables(
  targetSchema: GraphQLSchema,
  fragmentSet: any,
  validFragments: Array<FragmentDefinitionNode>,
  validFragmentsWithType: { [name: string]: GraphQLType },
  usedFragments: Array<string>,
  onOverlappingAliases: () => void,
  delegationContext: DelegationContext<any>,
  getProvidedSelections?: GetProvidedSelections,
) {
  let remainingFragments = usedFragments.slice();

  let usedVariables: Array<string> = [];
  const newFragments: Array<FragmentDefinitionNode> = [];

  let expandedFragments: Set<string> | undefined;
  while (remainingFragments.length !== 0) {
    const nextFragmentName = remainingFragments.pop()!;
    expandedFragments ??= new Set<string>();
    if (expandedFragments.has(nextFragmentName)) {
      continue;
    }
    expandedFragments.add(nextFragmentName);
    const fragment = validFragments.find(fr => fr.name.value === nextFragmentName);
    if (fragment != null) {
      const name = nextFragmentName;
      const typeName = fragment.typeCondition.name.value;
      const type = targetSchema.getType(typeName);
      if (type == null) {
        throw new Error(
          `Fragment reference type "${typeName}", but the type is not contained within the target schema.`,
        );
      }
      const {
        selectionSet,
        usedFragments: fragmentUsedFragments,
        usedVariables: fragmentUsedVariables,
      } = finalizeSelectionSet(
        targetSchema,
        type,
        validFragmentsWithType,
        fragment.selectionSet,
        onOverlappingAliases,
        delegationContext,
        validFragments,
        getProvidedSelections,
      );
      remainingFragments = union(remainingFragments, fragmentUsedFragments);
      usedVariables = union(usedVariables, fragmentUsedVariables);

      if (name && !(name in fragmentSet)) {
        fragmentSet[name] = true;
        // skip fragments that were fully filtered away (e.g. all fields are
        // @external in the target subgraph). fragment spreads referencing them
        // will be stripped from the document in a subsequent pass.
        if (selectionSet.selections.length > 0) {
          newFragments.push({
            kind: Kind.FRAGMENT_DEFINITION,
            name: {
              kind: Kind.NAME,
              value: name,
            },
            typeCondition: fragment.typeCondition,
            selectionSet,
          });
        }
      }
    }
  }

  return {
    usedVariables,
    newFragments,
    fragmentSet,
  };
}

const filteredSelectionSetVisitorKeys: ASTVisitorKeyMap = {
  SelectionSet: ['selections'],
  Field: ['selectionSet'],
  InlineFragment: ['selectionSet'],
  FragmentDefinition: ['selectionSet'],
};

const variablesVisitorKeys: ASTVisitorKeyMap = {
  SelectionSet: ['selections'],
  Field: ['arguments', 'directives', 'selectionSet'],
  Argument: ['value'],

  InlineFragment: ['directives', 'selectionSet'],
  FragmentSpread: ['directives'],
  FragmentDefinition: ['selectionSet'],

  ObjectValue: ['fields'],
  ObjectField: ['name', 'value'],
  Directive: ['arguments'],
  ListValue: ['values'],
};

function finalizeSelectionSet(
  schema: GraphQLSchema,
  type: GraphQLType,
  validFragments: { [name: string]: GraphQLType },
  selectionSet: SelectionSetNode,
  onOverlappingAliases: () => void,
  delegationContext: DelegationContext<any>,
  fragmentDefinitions?: ReadonlyArray<FragmentDefinitionNode>,
  getProvidedSelections?: GetProvidedSelections,
) {
  const usedFragments: Array<string> = [];
  const usedVariables: Array<string> = [];

  const typeInfo = getTypeInfoWithType(schema, type);
  const seenNonNullableMap = new WeakMap<readonly ASTNode[], Set<string>>();
  const seenNullableMap = new WeakMap<readonly ASTNode[], Set<string>>();

  const filteredSelectionSet = filterSelectionSet(
    schema,
    typeInfo,
    validFragments,
    selectionSet,
    onOverlappingAliases,
    usedFragments,
    seenNonNullableMap,
    seenNullableMap,
    delegationContext,
    fragmentDefinitions,
    getProvidedSelections,
  );

  visit(
    filteredSelectionSet,
    {
      [Kind.VARIABLE]: variableNode => {
        usedVariables.push(variableNode.name.value);
      },
    },
    // visitorKeys argument usage a la https://github.com/gatsbyjs/gatsby/blob/master/packages/gatsby-source-graphql/src/batching/merge-queries.js
    // empty keys cannot be removed only because of typescript errors
    // will hopefully be fixed in future version of graphql-js to be optional
    variablesVisitorKeys as any,
  );

  return {
    selectionSet: filteredSelectionSet,
    usedFragments,
    usedVariables,
  };
}

function filterSelectionSet(
  schema: GraphQLSchema,
  typeInfo: TypeInfo,
  validFragments: { [name: string]: GraphQLType },
  selectionSet: SelectionSetNode,
  onOverlappingAliases: () => void,
  usedFragments: Array<string>,
  seenNonNullableMap: WeakMap<readonly ASTNode[], Set<string>>,
  seenNullableMap: WeakMap<readonly ASTNode[], Set<string>>,
  delegationContext: DelegationContext<any>,
  fragmentDefinitions?: ReadonlyArray<FragmentDefinitionNode>,
  getProvidedSelections?: GetProvidedSelections,
) {
  const typenameInFragments = new Map<string, Map<SelectionSetNode, boolean>>();
  // Deferred inline fragments are rewritten on leave. Their child fields that
  // are absent from this subschema are stripped during the field enter visit,
  // so we snapshot @requires / key dependencies on enter (from the original
  // selection set) before those children disappear. Use a stack because leave
  // may receive a replaced node object after child edits.
  const deferredDependencyStack: Array<SelectionNode[] | null> = [];
  // Taken on enter for the same reason, and put back on leave.
  const providedSelectionsStack: Array<readonly SelectionNode[]> = [];
  // Cached once - visited once per selection node otherwise.
  const forwardDefer = shouldForwardDefer(delegationContext);
  const variableValues = getCoercedVariableValues(delegationContext.info?.variableValues) ?? {};
  const fragmentDefsByName: Record<string, FragmentDefinitionNode> = Object.create(null);
  if (fragmentDefinitions) {
    for (const frag of fragmentDefinitions) {
      fragmentDefsByName[frag.name.value] = frag;
    }
  }

  return visit(
    selectionSet,
    visitWithTypeInfo(typeInfo, {
      [Kind.FIELD]: {
        enter: node => {
          const parentType = typeInfo.getParentType();
          const field = typeInfo.getFieldDef();
          if (
            parentType != null &&
            field != null &&
            isOverridden(delegationContext, parentType.name, field.name)
          ) {
            return null;
          }
          const isOnFieldsType = isObjectType(parentType) || isInterfaceType(parentType);
          if (isOnFieldsType && !field) {
            return null;
          }
          providedSelectionsStack.push(
            (isOnFieldsType && getProvidedSelections?.(parentType.name, node)) || [],
          );
          if (isOnFieldsType && field) {
            const args = field.args != null ? field.args : [];
            const argsMap = Object.create(null);
            for (const arg of args) {
              argsMap[arg.name] = arg;
            }
            if (node.arguments != null) {
              const newArgs = [];
              for (const arg of node.arguments) {
                if (arg.name.value in argsMap) {
                  newArgs.push(arg);
                }
              }
              if (newArgs.length !== node.arguments.length) {
                return {
                  ...node,
                  arguments: newArgs,
                };
              }
            }
          }
          if (isUnionType(parentType) && typeInfo.getType() == null) {
            const possibleTypeNames: Array<string> = [];
            const fieldName = node.name.value;
            for (const memberType of parentType.getTypes()) {
              const memberFields = memberType.getFields();
              const possibleField = memberFields[fieldName];
              if (
                possibleField != null &&
                !isOverridden(delegationContext, memberType.name, fieldName)
              ) {
                const namedType = getNamedType(possibleField.type);
                // If the field is a leaf type, it cannot have a selection set
                if (node.selectionSet?.selections?.length && isLeafType(namedType)) {
                  continue;
                }
                // If the field is a composite type, it must have a selection set
                if (!node.selectionSet?.selections?.length && isCompositeType(namedType)) {
                  continue;
                }
                possibleTypeNames.push(memberType.name);
              }
            }
            if (possibleTypeNames.length > 0) {
              const spreads = possibleTypeNames.map(possibleTypeName => {
                if (!node.selectionSet?.selections) {
                  // leaf field, no selection set. return as is we're sure it exists
                  return {
                    kind: Kind.INLINE_FRAGMENT,
                    typeCondition: {
                      kind: Kind.NAMED_TYPE,
                      name: {
                        kind: Kind.NAME,
                        value: possibleTypeName,
                      },
                    },
                    selectionSet: {
                      kind: Kind.SELECTION_SET,
                      selections: [node],
                    },
                  };
                }

                // object field with selection set. filter it recursively
                const possibleType = schema.getType(possibleTypeName) as GraphQLObjectType; // it's an object type because union members must be objects

                const possibleField = possibleType.getFields()[node.name.value];
                if (!possibleField) {
                  // the field does not exist on the possible type, skip the spread altogether
                  return undefined;
                }

                // recursively filter the selection set because abstract types can be nested
                const fieldFilteredSelectionSet = filterSelectionSet(
                  schema,
                  getTypeInfoWithType(schema, possibleField.type),
                  validFragments,
                  node.selectionSet,
                  onOverlappingAliases,
                  usedFragments,
                  seenNonNullableMap,
                  seenNullableMap,
                  delegationContext,
                  fragmentDefinitions,
                  getProvidedSelections,
                );

                const selections = [
                  ...(getProvidedSelections?.(possibleTypeName, node) ?? []),
                  ...fieldFilteredSelectionSet.selections,
                ];
                if (!selections.length) {
                  // no selections remain after filtering the field, skip the spread altogether
                  return undefined;
                }

                return {
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: {
                      kind: Kind.NAME,
                      value: possibleTypeName,
                    },
                  },
                  selectionSet: {
                    kind: Kind.SELECTION_SET,
                    selections: [
                      {
                        ...node,
                        selectionSet: { kind: Kind.SELECTION_SET, selections },
                      },
                    ],
                  },
                };
              });
              const nonEmptySpreads = spreads.filter(
                spread => spread != null,
              ) as Array<InlineFragmentNode>;
              if (!nonEmptySpreads.length) {
                // no spreads remain after filtering, skip the field altogether.
                // this is important to avoid invalid ast nodes causing empty lines
                // in the resulting query
                return undefined;
              }
              // The field is replaced, so its `leave` is not called.
              providedSelectionsStack.pop();
              // graphql-js `visit` replaces a list element with the returned
              // value as-is — it does NOT splice arrays. Returning one node is
              // fine; multiple spreads are returned as an array and flattened
              // in SELECTION_SET.leave below (needed for union key fields like
              // `id` under StubMajor — graphql-tools#4965).
              if (nonEmptySpreads.length === 1) {
                return nonEmptySpreads[0];
              }
              return nonEmptySpreads;
            }
          }
          return undefined;
        },
        leave: node => {
          const providedSelections = providedSelectionsStack.pop();
          const type = typeInfo.getType();
          if (type == null) {
            return null;
          }
          const namedType = getNamedType(type);
          if (schema.getType(namedType.name) == null) {
            return null;
          }

          let newNode = node;
          if (providedSelections?.length) {
            newNode = {
              ...node,
              selectionSet: {
                kind: Kind.SELECTION_SET,
                selections: [...providedSelections, ...(node.selectionSet?.selections ?? [])],
              },
            };
          }

          if (isObjectType(namedType) || isInterfaceType(namedType)) {
            const selections =
              newNode.selectionSet != null ? newNode.selectionSet.selections : null;
            if (selections == null || selections.length === 0) {
              return null;
            }
          }

          // Gateway-owned nested @stream: strip so the subgraph returns the
          // full list and graphql-js streams locally. Root-field @stream is
          // kept so delegateToSchema's list AsyncIterable path can flush
          // early (same split as @defer omit vs forward).
          // Original graphql-tools#1941 covered nested proxied @stream this way.
          if (
            !forwardDefer &&
            hasStreamDirective(node.directives) &&
            !isOperationRootType(typeInfo.getParentType(), schema)
          ) {
            newNode = {
              ...newNode,
              directives: node.directives?.filter(directive => directive.name.value !== 'stream'),
            };
          }
          return newNode === node ? undefined : newNode;
        },
      },
      [Kind.FRAGMENT_SPREAD]: {
        enter: node => {
          // Gateway-owned @defer on a named spread: keep only @requires / key
          // dependencies from the fragment body (same as deferred inline
          // fragments), so merge still has the keys it needs.
          if (hasDeferDirective(node.directives, variableValues) && !forwardDefer) {
            const frag = fragmentDefsByName[node.name.value];
            if (!frag?.selectionSet?.selections?.length) {
              // Balance the stack: leave on the replacement (or null) path is
              // not taken; push nothing. Returning null does not create an
              // INLINE_FRAGMENT leave — no push needed.
              return null;
            }
            const dependencyParentType =
              schema.getType(frag.typeCondition.name.value) ?? typeInfo.getParentType();
            const dependencySelections = collectDeferredDependencySelections(
              frag.selectionSet.selections,
              dependencyParentType,
              delegationContext,
            );
            if (dependencySelections.length === 0) {
              return null;
            }
            // Push a null placeholder so INLINE_FRAGMENT.leave for the
            // replacement consumes it instead of an enclosing snapshot.
            deferredDependencyStack.push(null);
            return {
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: frag.typeCondition,
              selectionSet: {
                kind: Kind.SELECTION_SET,
                selections: dependencySelections,
              },
            };
          }
          if (!(node.name.value in validFragments)) {
            return null;
          }
          const parentType = typeInfo.getParentType();
          const innerType = validFragments[node.name.value];
          if (!implementsAbstractType(schema, parentType, innerType)) {
            return null;
          }

          usedFragments.push(node.name.value);
          return undefined;
        },
      },
      [Kind.SELECTION_SET]: {
        enter: (node, _key, _parent, _path) => {
          const parentType = typeInfo.getParentType();
          const { hasTypeNameField, selections } = filterTypenameFields(node.selections);
          if (
            hasTypeNameField ||
            (parentType != null &&
              (isAbstractType(parentType) ||
                fragmentsSelectTypename(selections, parentType.name, typenameInFragments)))
          ) {
            selections.unshift({
              kind: Kind.FIELD,
              name: {
                kind: Kind.NAME,
                value: '__typename',
              },
            });
          }
          return {
            ...node,
            selections,
          };
        },
        leave: node => {
          // Flatten spreads returned as arrays from FIELD.enter when a bare
          // field on a union is expanded into per-member inline fragments.
          // Without this, `visit` nests the array as a single selection and
          // the fragment is ignored at execution time.
          if (node.selections.some(selection => Array.isArray(selection))) {
            return {
              ...node,
              selections: node.selections.flat().filter(Boolean),
            };
          }
          return undefined;
        },
      },
      [Kind.INLINE_FRAGMENT]: {
        enter: node => {
          if (node.typeCondition != null) {
            const parentType = typeInfo.getParentType();
            const innerType = schema.getType(node.typeCondition.name.value);
            if (
              isUnionType(parentType) &&
              parentType.getTypes().some(t => t.name === innerType?.name)
            ) {
              // fall through to defer snapshot below
            } else if (!implementsAbstractType(schema, parentType, innerType)) {
              return null;
            }
          }
          if (
            !forwardDefer &&
            hasDeferDirective(node.directives, variableValues) &&
            node.selectionSet?.selections
          ) {
            // Snapshot before child fields absent from this schema are stripped
            const dependencyParentType =
              (node.typeCondition != null
                ? schema.getType(node.typeCondition.name.value)
                : typeInfo.getParentType()) ?? typeInfo.getParentType();
            deferredDependencyStack.push(
              collectDeferredDependencySelections(
                node.selectionSet.selections,
                dependencyParentType,
                delegationContext,
              ),
            );
          } else {
            deferredDependencyStack.push(null);
          }
          return undefined;
        },
        leave: (selection, _key, parent) => {
          const snappedDependencies = deferredDependencyStack.pop() ?? null;
          // Disabled @defer(if: false): strip the directive but keep selections.
          if (hasDisabledDeferDirective(selection.directives, variableValues)) {
            if (!selection.selectionSet?.selections?.length) {
              return null;
            }
            return {
              ...selection,
              directives: selection.directives?.filter?.(
                directive => directive.name.value !== 'defer',
              ),
            };
          }
          // When the subschema opts into `defer: true`, keep `@defer` and let
          // the subgraph stream patches. Otherwise `@defer` is gateway-owned:
          // omit deferred selections (keeping only @requires/key deps) so the
          // initial payload can flush before slow deferred fields resolve.
          if (hasDeferDirective(selection.directives, variableValues) && !forwardDefer) {
            const dependencySelections = snappedDependencies ?? [];
            if (dependencySelections.length === 0) {
              return null;
            }
            return {
              ...selection,
              directives: selection.directives?.filter?.(
                directive => directive.name.value !== 'defer',
              ),
              selectionSet: {
                kind: Kind.SELECTION_SET,
                selections: dependencySelections,
              },
            };
          }
          if (!selection.selectionSet?.selections?.length) {
            return null;
          }
          if (Array.isArray(parent)) {
            const selectionTypeName = selection.typeCondition?.name.value;
            if (selectionTypeName) {
              const selectionType = schema.getType(selectionTypeName);
              if (selectionType && 'getFields' in selectionType) {
                const selectionTypeFields = selectionType.getFields();
                let seenNonNullable = seenNonNullableMap.get(parent);
                if (!seenNonNullable) {
                  seenNonNullable = new Set();
                  seenNonNullableMap.set(parent, seenNonNullable);
                }
                let seenNullable = seenNullableMap.get(parent);
                if (!seenNullable) {
                  seenNullable = new Set();
                  seenNullableMap.set(parent, seenNullable);
                }
                selection = {
                  ...selection,
                  selectionSet: {
                    ...selection.selectionSet,
                    selections: selection.selectionSet.selections.map(subSelection => {
                      if (subSelection.kind === Kind.FIELD) {
                        const fieldName = subSelection.name.value;
                        if (!subSelection.alias) {
                          const field = selectionTypeFields[fieldName];
                          if (field) {
                            let currentNullable: boolean;
                            if (isNullableType(field.type)) {
                              seenNullable.add(fieldName);
                              currentNullable = true;
                            } else {
                              seenNonNullable.add(fieldName);
                              currentNullable = false;
                            }
                            if (seenNullable.has(fieldName) && seenNonNullable.has(fieldName)) {
                              onOverlappingAliases();
                              return {
                                ...subSelection,
                                alias: {
                                  kind: Kind.NAME,
                                  value: currentNullable
                                    ? `_nullable_${fieldName}`
                                    : `_nonNullable_${fieldName}`,
                                },
                              };
                            }
                          }
                        }
                      }
                      return subSelection;
                    }),
                  },
                };
              }
            }
          }
          // The parent selection set has `__typename` when a fragment needs it
          const { selections } = filterTypenameFields(selection.selectionSet.selections);
          if (selections.length === 0) {
            return null;
          }
          return {
            ...selection,
            selectionSet: {
              ...selection.selectionSet,
              selections,
            },
          };
        },
      },
    }),
    // visitorKeys argument usage a la https://github.com/gatsbyjs/gatsby/blob/master/packages/gatsby-source-graphql/src/batching/merge-queries.js
    // empty keys cannot be removed only because of typescript errors
    // will hopefully be fixed in future version of graphql-js to be optional
    filteredSelectionSetVisitorKeys as any,
  );
}

/**
 * True when an active `@defer` is present (`if` omitted, true, or a variable
 * that is not explicitly false). `@defer(if: false)` is not deferred.
 */
export function hasDeferDirective(
  directives: ReadonlyArray<DirectiveNode> | undefined,
  variableValues: Record<string, unknown> = {},
): boolean {
  if (directives == null) {
    return false;
  }
  for (let i = 0; i < directives.length; i++) {
    const directive = directives[i]!;
    if (directive.name.value !== 'defer') {
      continue;
    }
    return evaluateDeferIfArgument(directive, variableValues);
  }
  return false;
}

/** True when `@defer(if: false)` (literal or variable) is present. */
function hasDisabledDeferDirective(
  directives: ReadonlyArray<DirectiveNode> | undefined,
  variableValues: Record<string, unknown> = {},
): boolean {
  if (directives == null) {
    return false;
  }
  for (let i = 0; i < directives.length; i++) {
    const directive = directives[i]!;
    if (directive.name.value !== 'defer') {
      continue;
    }
    return !evaluateDeferIfArgument(directive, variableValues);
  }
  return false;
}

function evaluateDeferIfArgument(
  directive: DirectiveNode,
  variableValues: Record<string, unknown>,
): boolean {
  const ifArg = directive.arguments?.find(arg => arg.name.value === 'if');
  if (ifArg == null) {
    return true;
  }
  const valueNode = ifArg.value;
  if (valueNode.kind === Kind.BOOLEAN) {
    return valueNode.value;
  }
  if (valueNode.kind === Kind.VARIABLE) {
    const name = valueNode.name.value;
    if (!Object.prototype.hasOwnProperty.call(variableValues, name)) {
      // Missing variable: GraphQL default for @defer(if:) is true.
      return true;
    }
    return variableValues[name] !== false;
  }
  return true;
}

function hasStreamDirective(directives: ReadonlyArray<DirectiveNode> | undefined): boolean {
  if (directives == null) {
    return false;
  }
  for (let i = 0; i < directives.length; i++) {
    if (directives[i]!.name.value === 'stream') {
      return true;
    }
  }
  return false;
}

function isOperationRootType(
  parentType: GraphQLNamedType | null | undefined,
  schema: GraphQLSchema,
): boolean {
  if (parentType == null) {
    return false;
  }
  return (
    parentType === schema.getQueryType() ||
    parentType === schema.getMutationType() ||
    parentType === schema.getSubscriptionType()
  );
}

export function shouldForwardDefer(delegationContext: DelegationContext<any>): boolean {
  // Subscription results are already a stream of events. A forwarded `@defer`
  // patch arrives as another event, so the gateway keeps `@defer` itself.
  if (delegationContext.operation === 'subscription') {
    return false;
  }
  const config = delegationContext.subschemaConfig as { defer?: boolean } | undefined;
  return config?.defer === true && !isStreamedRootList(delegationContext);
}

/**
 * True when the delegated field is a list with `@stream`. Mesh passes on its items one by one, and
 * does not read payloads for nested `@defer` or `@stream` from that response.
 */
export function isStreamedRootList({
  operation,
  returnType,
  info,
}: DelegationContext<any>): boolean {
  return (
    operation === 'query' &&
    isListType(getNullableType(returnType)) &&
    info?.fieldNodes?.some(({ directives }) => hasStreamDirective(directives)) === true
  );
}

/**
 * From a deferred selection set, keep only the fields this subschema must
 * resolve immediately as dependencies of deferred fields that will be merged
 * later (typically `@requires` / key fields from `fieldSelectionSets`).
 * Deferred fields that this subschema itself owns are dropped so they can
 * resolve incrementally on the gateway.
 */
function collectDeferredDependencySelections(
  selections: readonly SelectionNode[],
  parentType: GraphQLNamedType | null | undefined,
  delegationContext: DelegationContext<any>,
): SelectionNode[] {
  if (!parentType || !('getFields' in parentType)) {
    return [];
  }
  const stitchingInfo = delegationContext.info?.schema.extensions?.stitchingInfo as
    StitchingInfo | undefined;
  const typeConfig = stitchingInfo?.mergedTypes?.[parentType.name];
  const parentFields = (parentType as GraphQLObjectType).getFields();

  const dependencies: SelectionNode[] = [];
  const seen = new Set<string>();

  function addDependencyField(field: Extract<SelectionNode, { kind: 'Field' }>) {
    const fieldName = field.name.value;
    if (parentFields[fieldName] == null) {
      return;
    }
    const existingIndex = dependencies.findIndex(
      d => d.kind === Kind.FIELD && d.name.value === fieldName && !d.alias,
    );
    if (existingIndex >= 0) {
      const existing = dependencies[existingIndex] as Extract<SelectionNode, { kind: 'Field' }>;
      // Merge nested selection sets (e.g. dimensions { width }) onto the kept field.
      if (field.selectionSet?.selections?.length) {
        const mergedSelections = [
          ...(existing.selectionSet?.selections ?? []),
          ...field.selectionSet.selections,
        ];
        dependencies[existingIndex] = {
          ...existing,
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: mergedSelections,
          },
        };
      }
      return;
    }
    if (seen.has(fieldName) && !field.selectionSet) {
      return;
    }
    seen.add(fieldName);
    // Retain full field AST including nested selection sets; scalars stay bare.
    dependencies.push({
      kind: Kind.FIELD,
      name: field.name,
      alias: field.alias,
      arguments: field.arguments,
      directives: field.directives,
      selectionSet: field.selectionSet,
    });
  }

  function addDependenciesForMergedField(fieldName: string) {
    // fieldSelectionSets: for each subschema that owns `fieldName`, the
    // selection set of sibling fields that must already be on the parent
    // (e.g. @requires). Those siblings often live on *this* subschema.
    if (typeConfig?.fieldSelectionSets) {
      for (const fieldMap of typeConfig.fieldSelectionSets.values()) {
        const requiredSelectionSet = fieldMap?.[fieldName];
        if (!requiredSelectionSet?.selections) {
          continue;
        }
        for (const requiredSelection of requiredSelectionSet.selections) {
          if (requiredSelection.kind === Kind.FIELD) {
            addDependencyField(requiredSelection);
          }
        }
      }
    }
    // Also honour @provides-style dependency maps when present.
    const provided = getProvidedSelectionsByField(
      typeConfig,
      delegationContext.subschema as Subschema,
    )?.[fieldName];
    if (provided?.selections) {
      for (const providedSelection of provided.selections) {
        if (providedSelection.kind === Kind.FIELD) {
          addDependencyField(providedSelection);
        }
      }
    }
  }

  const visitedFragments = new Set<string>();
  function walk(nodes: readonly SelectionNode[]) {
    for (const node of nodes) {
      if (node.kind === Kind.FIELD) {
        const fieldName = node.name.value;
        const fieldOnSubschema = parentFields[fieldName] != null;
        if (!fieldOnSubschema) {
          // Deferred field lives on another subschema - pull in the
          // @requires / key fields this subschema must supply first.
          addDependenciesForMergedField(fieldName);
        }
        // If the field is on this subschema, drop it so @defer can flush
        // before local resolution (gateway-owned incremental delivery).
      } else if (node.kind === Kind.INLINE_FRAGMENT && node.selectionSet) {
        walk(node.selectionSet.selections);
      } else if (node.kind === Kind.FRAGMENT_SPREAD) {
        // Nested named spreads inside a deferred selection must contribute
        // the same @requires / key dependencies as inline fragments.
        if (visitedFragments.has(node.name.value)) {
          continue;
        }
        visitedFragments.add(node.name.value);
        const fragDef = delegationContext.info?.fragments?.[node.name.value];
        if (fragDef?.selectionSet?.selections) {
          walk(fragDef.selectionSet.selections);
        }
      }
    }
  }

  walk(selections);
  return dependencies;
}

function union(...arrays: Array<Array<string>>): Array<string> {
  const cache: Record<string, boolean> = Object.create(null);
  const result: Array<string> = [];
  for (const array of arrays) {
    for (const item of array) {
      if (!(item in cache)) {
        cache[item] = true;
        result.push(item);
      }
    }
  }
  return result;
}
