import { getNamedType, isAbstractType, isInterfaceType, isObjectType, Kind } from 'graphql';
import type {
  DirectiveNode,
  FieldNode,
  FragmentDefinitionNode,
  GraphQLSchema,
  InlineFragmentNode,
  SelectionNode,
} from 'graphql';
import { fieldNodeKey } from './fieldNodeKey.js';
import { selectionSetOf } from './setBasics.js';
import { skipIncludeGateKey } from './skipIncludeStamp.js';

export interface SelectionScope {
  schema: GraphQLSchema;
  fragments: Record<string, FragmentDefinitionNode>;
}

/** A field, with the fragments around it that narrow its type or gate it. */
interface ScopedField {
  field: FieldNode;
  /** Outermost first. */
  scopes: readonly InlineFragmentNode[];
  /** Narrowest type the field is selected on. */
  typeName: string | undefined;
  /** Every `@skip` / `@include` that applies, including the field's own. */
  gates: readonly string[];
}

function gatesOf(directives: readonly DirectiveNode[] | undefined): DirectiveNode[] {
  return (directives ?? []).filter(d => d.name.value === 'skip' || d.name.value === 'include');
}

/** True when every object of type `typeName` also matches `condition`. */
function typeSatisfies(
  schema: GraphQLSchema,
  typeName: string | undefined,
  condition: string | undefined,
): boolean {
  if (condition == null || typeName === condition) {
    return true;
  }
  const type = typeName == null ? undefined : schema.getType(typeName);
  const abstract = schema.getType(condition);
  return (
    isAbstractType(abstract) &&
    (isObjectType(type) || isInterfaceType(type)) &&
    schema.isSubType(abstract, type)
  );
}

function scopedFields(
  selections: readonly SelectionNode[],
  typeName: string | undefined,
  ctx: SelectionScope,
  scopes: readonly InlineFragmentNode[] = [],
  gates: readonly string[] = [],
  out: ScopedField[] = [],
): ScopedField[] {
  for (const sel of selections) {
    if (sel.kind === Kind.FIELD) {
      const own = gatesOf(sel.directives).map(skipIncludeGateKey);
      out.push({ field: sel, scopes, typeName, gates: own.length ? [...gates, ...own] : gates });
      continue;
    }
    const fragment = sel.kind === Kind.FRAGMENT_SPREAD ? ctx.fragments[sel.name.value] : sel;
    if (!fragment) {
      continue;
    }
    const condition = fragment.typeCondition?.name.value;
    const narrows = !typeSatisfies(ctx.schema, typeName, condition);
    const directives =
      fragment === sel
        ? gatesOf(sel.directives)
        : [...gatesOf(fragment.directives), ...gatesOf(sel.directives)];
    scopedFields(
      fragment.selectionSet.selections,
      narrows ? condition : typeName,
      ctx,
      narrows || directives.length
        ? [
            ...scopes,
            {
              kind: Kind.INLINE_FRAGMENT,
              typeCondition: narrows ? fragment.typeCondition : undefined,
              directives,
              selectionSet: fragment.selectionSet,
            },
          ]
        : scopes,
      directives.length ? [...gates, ...directives.map(skipIncludeGateKey)] : gates,
      out,
    );
  }
  return out;
}

/** True when `have` is selected whenever `want` is. */
function appliesTo(have: ScopedField, want: ScopedField, schema: GraphQLSchema): boolean {
  return (
    typeSatisfies(schema, want.typeName, have.typeName) &&
    have.gates.every(gate => want.gates.includes(gate))
  );
}

function childTypeName(
  { field, typeName }: ScopedField,
  schema: GraphQLSchema,
): string | undefined {
  const type = typeName == null ? undefined : schema.getType(typeName);
  const child =
    isObjectType(type) || isInterfaceType(type) ? type.getFields()[field.name.value] : undefined;
  return child && getNamedType(child.type).name;
}

/** Put a field back inside its fragments, sharing them with the previous field if equal. */
function pushScoped(
  out: Array<{ scopes: readonly InlineFragmentNode[]; fields: FieldNode[] }>,
  scopes: readonly InlineFragmentNode[],
  field: FieldNode,
): void {
  const last = out.at(-1);
  if (last?.scopes === scopes) {
    last.fields.push(field);
  } else {
    out.push({ scopes, fields: [field] });
  }
}

/**
 * The part of `wanted` that `planned` does not select yet, at any depth. Both apply
 * to objects of type `typeName`. `__typename` never counts as missing.
 */
export function uncoveredSelections(
  wanted: readonly SelectionNode[],
  planned: readonly SelectionNode[],
  typeName: string | undefined,
  ctx: SelectionScope,
  /** Gates of the fields above that already hold for `wanted`. */
  outerGates: readonly string[] = [],
): SelectionNode[] {
  if (!planned.length) {
    return [...wanted];
  }
  const have = scopedFields(planned, typeName, ctx);
  const uncovered: Array<{ scopes: readonly InlineFragmentNode[]; fields: FieldNode[] }> = [];
  for (const want of scopedFields(wanted, typeName, ctx, [], outerGates)) {
    const { field, scopes } = want;
    if (field.name.value === '__typename') {
      continue;
    }
    const key = fieldNodeKey(field);
    const same = have.filter(h => fieldNodeKey(h.field) === key && appliesTo(h, want, ctx.schema));
    if (!same.length) {
      pushScoped(uncovered, scopes, field);
    } else if (field.selectionSet) {
      const rest = uncoveredSelections(
        field.selectionSet.selections,
        same.flatMap(h => h.field.selectionSet?.selections ?? []),
        childTypeName(want, ctx.schema),
        ctx,
        want.gates,
      );
      if (rest.length) {
        pushScoped(uncovered, scopes, { ...field, selectionSet: selectionSetOf(rest) });
      }
    }
  }
  return uncovered.flatMap(({ scopes, fields }) =>
    scopes.reduceRight<SelectionNode[]>(
      (selections, scope) => [{ ...scope, selectionSet: selectionSetOf(selections) }],
      fields,
    ),
  );
}

/**
 * Extend each composite field in `planned` with what `wanted` selects under the
 * same field. Fields that only `wanted` has are not added.
 */
export function completeSelections(
  planned: readonly SelectionNode[],
  wanted: readonly SelectionNode[],
  typeName: string | undefined,
  ctx: SelectionScope,
): readonly SelectionNode[] {
  const candidates = scopedFields(wanted, typeName, ctx).filter(w => w.field.selectionSet);
  if (!candidates.length) {
    return planned;
  }
  const complete = (
    selections: readonly SelectionNode[],
    parentTypeName: string | undefined,
  ): readonly SelectionNode[] => {
    let changed = false;
    // A field can be listed more than once. Its occurrences are judged together,
    // and only the first one is extended.
    const occurrences = scopedFields(selections, parentTypeName, ctx).filter(
      o => !o.gates.length && typeSatisfies(ctx.schema, parentTypeName, o.typeName),
    );
    const completedKeys = new Set<string>();
    const next = selections.map(sel => {
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const inner = complete(
          sel.selectionSet.selections,
          sel.typeCondition?.name.value ?? parentTypeName,
        );
        changed ||= inner !== sel.selectionSet.selections;
        return inner === sel.selectionSet.selections
          ? sel
          : { ...sel, selectionSet: selectionSetOf(inner) };
      }
      if (sel.kind !== Kind.FIELD || !sel.selectionSet) {
        return sel;
      }
      const key = fieldNodeKey(sel);
      if (completedKeys.has(key)) {
        return sel;
      }
      completedKeys.add(key);
      const missing = uncoveredSelections(
        candidates.flatMap(w =>
          fieldNodeKey(w.field) === key && typeSatisfies(ctx.schema, parentTypeName, w.typeName)
            ? underGates(w)
            : [],
        ),
        [
          ...sel.selectionSet.selections,
          ...occurrences.flatMap(o =>
            o.field !== sel && fieldNodeKey(o.field) === key
              ? (o.field.selectionSet?.selections ?? [])
              : [],
          ),
        ],
        childTypeName({ field: sel, typeName: parentTypeName, scopes: [], gates: [] }, ctx.schema),
        ctx,
      );
      if (!missing.length) {
        return sel;
      }
      changed = true;
      return {
        ...sel,
        selectionSet: selectionSetOf([...sel.selectionSet.selections, ...missing]),
      };
    });
    return changed ? next : selections;
  };
  return complete(planned, typeName);
}

/** Sub-selections of a field, under every gate that applies to the field itself. */
function underGates({ field, scopes }: ScopedField): readonly SelectionNode[] {
  const gates = [...scopes.flatMap(s => gatesOf(s.directives)), ...gatesOf(field.directives)];
  return gates.reduceRight<readonly SelectionNode[]>(
    (selections, gate) => [
      { kind: Kind.INLINE_FRAGMENT, directives: [gate], selectionSet: selectionSetOf(selections) },
    ],
    field.selectionSet?.selections ?? [],
  );
}
