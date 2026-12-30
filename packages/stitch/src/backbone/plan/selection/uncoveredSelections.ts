import { getNamedType, isAbstractType, isInterfaceType, isObjectType, Kind } from 'graphql';
import type {
  DirectiveNode,
  FieldNode,
  FragmentDefinitionNode,
  GraphQLSchema,
  InlineFragmentNode,
  SelectionNode,
} from 'graphql';
import { sharesFragments } from '../../referencedFragments.js';
import { enclosingTypeConditionsIntersect } from '../typeGuards.js';
import { fieldNodeKey } from './fieldNodeKey.js';
import { selectionSetOf } from './setBasics.js';
import { skipIncludeGateKey } from './skipIncludeStamp.js';
import { sharedUnplanned } from './unplannedSelections.js';

export interface SelectionScope {
  schema: GraphQLSchema;
  fragments: Record<string, FragmentDefinitionNode>;
}

/** A field, with the fragments around it that narrow its type or gate it. */
interface ScopedField {
  field: FieldNode;
  /** Outermost first. */
  scopes: readonly InlineFragmentNode[];
  /** Type that declares the field. */
  typeName: string | undefined;
  /** Every type an object must match, outermost first. Interfaces can overlap. */
  typeConditions: readonly string[];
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

function anySatisfies(
  schema: GraphQLSchema,
  typeNames: readonly string[],
  condition: string,
): boolean {
  return typeNames.some(typeName => typeSatisfies(schema, typeName, condition));
}

function scopedFields(
  selections: readonly SelectionNode[],
  typeName: string | undefined,
  ctx: SelectionScope,
  scopes: readonly InlineFragmentNode[] = [],
  gates: readonly string[] = [],
  typeConditions: readonly string[] = typeName == null ? [] : [typeName],
  out: ScopedField[] = [],
): ScopedField[] {
  for (const sel of selections) {
    if (sel.kind === Kind.FIELD) {
      const own = gatesOf(sel.directives).map(skipIncludeGateKey);
      out.push({
        field: sel,
        scopes,
        typeName,
        typeConditions,
        gates: own.length ? [...gates, ...own] : gates,
      });
      continue;
    }
    const fragment = sel.kind === Kind.FRAGMENT_SPREAD ? ctx.fragments[sel.name.value] : sel;
    if (!fragment) {
      continue;
    }
    const condition = fragment.typeCondition?.name.value;
    // An outer condition can already imply this one. The fragment still has to stay when
    // the type right around it does not declare the fields inside.
    const narrows = condition != null && !typeSatisfies(ctx.schema, typeName, condition);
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
      narrows && !anySatisfies(ctx.schema, typeConditions, condition)
        ? [...typeConditions, condition]
        : typeConditions,
      out,
    );
  }
  return out;
}

/** Fields by name, alias and arguments, so that large selections stay cheap to compare. */
function byFieldKey(fields: readonly ScopedField[]): Map<string, ScopedField[]> {
  const byKey = new Map<string, ScopedField[]>();
  for (const field of fields) {
    const key = fieldNodeKey(field.field);
    const list = byKey.get(key);
    if (list) {
      list.push(field);
    } else {
      byKey.set(key, [field]);
    }
  }
  return byKey;
}

/** True when every object that matches all of `matched` gets the field. */
function selectedOnEvery(
  { typeConditions }: ScopedField,
  matched: readonly string[],
  schema: GraphQLSchema,
): boolean {
  return typeConditions.every(condition => anySatisfies(schema, matched, condition));
}

/** True when `have` is selected whenever `want` is. */
function appliesTo(have: ScopedField, want: ScopedField, schema: GraphQLSchema): boolean {
  return (
    selectedOnEvery(have, want.typeConditions, schema) &&
    have.gates.every(gate => want.gates.includes(gate))
  );
}

function childTypeName(
  { field, typeName }: Pick<ScopedField, 'field' | 'typeName'>,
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
  if (sharesFragments(ctx.fragments)) {
    return sharedUnplanned(wanted, planned, ctx.fragments);
  }
  const haveByKey = byFieldKey(scopedFields(planned, typeName, ctx));
  const uncovered: Array<{ scopes: readonly InlineFragmentNode[]; fields: FieldNode[] }> = [];
  for (const want of scopedFields(wanted, typeName, ctx, [], outerGates)) {
    const { field, scopes } = want;
    if (field.name.value === '__typename') {
      continue;
    }
    const same = haveByKey
      .get(fieldNodeKey(field))
      ?.filter(have => appliesTo(have, want, ctx.schema));
    if (!same?.length) {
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
  if (sharesFragments(ctx.fragments)) {
    return planned;
  }
  const candidates = scopedFields(wanted, typeName, ctx).filter(w => w.field.selectionSet);
  if (!candidates.length) {
    return planned;
  }
  const candidatesByKey = byFieldKey(candidates);
  const complete = (
    selections: readonly SelectionNode[],
    parentTypeName: string | undefined,
    typeConditions: readonly string[],
  ): readonly SelectionNode[] => {
    let changed = false;
    // A field can be listed more than once. Its occurrences are judged together,
    // and only the first one is extended.
    const occurrencesByKey = byFieldKey(
      scopedFields(selections, parentTypeName, ctx).filter(
        o =>
          o.field.selectionSet && !o.gates.length && selectedOnEvery(o, typeConditions, ctx.schema),
      ),
    );
    const completedKeys = new Set<string>();
    const next = selections.map(sel => {
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const condition = sel.typeCondition?.name.value;
        const inner = complete(
          sel.selectionSet.selections,
          condition ?? parentTypeName,
          condition == null ? typeConditions : [...typeConditions, condition],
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
      const childType = childTypeName({ field: sel, typeName: parentTypeName }, ctx.schema);
      const missing = uncoveredSelections(
        (candidatesByKey.get(key) ?? []).flatMap(w =>
          selectedOnEvery(w, typeConditions, ctx.schema)
            ? underChildType(w, childType, ctx.schema)
            : [],
        ),
        [
          ...sel.selectionSet.selections,
          ...(occurrencesByKey.get(key) ?? []).flatMap(o =>
            o.field === sel ? [] : (o.field.selectionSet?.selections ?? []),
          ),
        ],
        childType,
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
  return complete(planned, typeName, typeName == null ? [] : [typeName]);
}

/**
 * Sub-selections of a field, kept under the type that field returns when the field
 * they are added to returns a broader type: `id` of `Named.part: SpecialPart` goes
 * into `Priced.part: Part` as `... on SpecialPart { id }`.
 */
function underChildType(
  wanted: ScopedField,
  childType: string | undefined,
  schema: GraphQLSchema,
): readonly SelectionNode[] {
  const selections = underGates(wanted);
  const own = childTypeName(wanted, schema);
  if (own == null || childType == null || typeSatisfies(schema, childType, own)) {
    return selections;
  }
  return enclosingTypeConditionsIntersect(schema, [childType, own])
    ? [
        {
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: { kind: Kind.NAMED_TYPE, name: { kind: Kind.NAME, value: own } },
          selectionSet: selectionSetOf(selections),
        },
      ]
    : [];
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
