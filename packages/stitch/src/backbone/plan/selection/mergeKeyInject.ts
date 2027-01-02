import {
  Kind,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { markPlannerStitchKeyInject, mergeKeyResponseName } from '../../stitchKeyAlias.js';
import { directivesIdentity } from '../optimize/fetchKeys.js';
import { fieldNamesFromProvidesSelectionSet } from '../provides.js';
import { getNestedProvidesSelectionSet } from '../providesAndAvailability.js';
import { isSkipOrIncludeDirective } from './mergeFieldsOccupancy.js';
import { selectionsUnderFieldName } from './remnant.js';
import {
  allocateStitchKeyResponseName,
  collectObjectResponseKeys,
  responseKeyTakenByDifferentField,
} from './responseKeys.js';
import { selectionSetOf } from './setBasics.js';
import { skipIncludeGateKey } from './skipIncludeStamp.js';

/** Every field that `selections` put under `responseKey`, in any fragment and with any gate. */
function fieldsUnderResponseKey(
  selections: readonly SelectionNode[],
  responseKey: string,
  fragments: Record<string, FragmentDefinitionNode> | undefined,
  found: FieldNode[] = [],
  seen = new Set<string>(),
): FieldNode[] {
  for (const sel of selections) {
    if (sel.kind === Kind.FIELD) {
      if ((sel.alias?.value ?? sel.name.value) === responseKey) {
        found.push(sel);
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      fieldsUnderResponseKey(sel.selectionSet.selections, responseKey, fragments, found, seen);
    } else if (!seen.has(sel.name.value)) {
      seen.add(sel.name.value);
      const fragment = fragments?.[sel.name.value];
      if (fragment) {
        fieldsUnderResponseKey(
          fragment.selectionSet.selections,
          responseKey,
          fragments,
          found,
          seen,
        );
      }
    }
  }
  return found;
}

function conflictsBelow(
  keyNode: FieldNode,
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode> | undefined,
): boolean {
  const below: SelectionNode[] = [];
  for (const field of fieldsUnderResponseKey(
    selections,
    mergeKeyResponseName(keyNode),
    fragments,
  )) {
    if (field.name.value !== keyNode.name.value) {
      return true;
    }
    for (const child of field.selectionSet?.selections ?? []) {
      below.push(child);
    }
  }
  return (
    below.length > 0 &&
    (keyNode.selectionSet?.selections ?? []).some(
      child => child.kind === Kind.FIELD && conflictsBelow(child, below, fragments),
    )
  );
}

/** `keyNode` under a planner alias, stamped with the response name merge callbacks read. */
function isolateKey(
  keyNode: FieldNode,
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode> | undefined,
): FieldNode {
  const expected = mergeKeyResponseName(keyNode);
  const used = collectObjectResponseKeys(selectionSet, fragments);
  used.add(expected);
  return markPlannerStitchKeyInject(
    {
      ...keyNode,
      alias: { kind: Kind.NAME, value: allocateStitchKeyResponseName(expected, used) },
    },
    expected,
  );
}

/**
 * Inject a merge-key FieldNode without taking a response name that another field
 * uses (`upc: name` + injected `upc`, or `mergeKey: name` + key `mergeKey: id`),
 * also below a composite key. Follow-up nodes read `__stitch_key_*` aliases via
 * parentWithStitchKeysAsFields in execute.
 */
export function mergeKeyFieldForInjection(
  keyNode: FieldNode,
  selectionSet: SelectionSetNode,
  fragments?: Record<string, FragmentDefinitionNode>,
): FieldNode {
  const responseName = mergeKeyResponseName(keyNode);
  const taken =
    responseName === keyNode.name.value
      ? responseKeyTakenByDifferentField(selectionSet, responseName, fragments)
      : fieldsUnderResponseKey(selectionSet.selections, responseName, fragments).some(
          field => field.name.value !== keyNode.name.value,
        );
  if (!taken && !conflictsBelow(keyNode, selectionSet.selections, fragments)) {
    return keyNode;
  }
  return isolateKey(keyNode, selectionSet, fragments);
}

/**
 * The whole composite `keyNode` under a planner alias when a client alias below its field takes
 * the name of one of its key fields, or `undefined` when the key can join that field.
 */
export function compositeKeyBesideConflict(
  keyNode: FieldNode,
  selectionSet: SelectionSetNode,
  fragments?: Record<string, FragmentDefinitionNode>,
): FieldNode | undefined {
  if (!conflictsBelow(keyNode, selectionSet.selections, fragments)) {
    return undefined;
  }
  return isolateKey(keyNode, selectionSet, fragments);
}

/**
 * Move `@skip`/`@include` from a field onto an inline fragment wrap so two
 * independently gated occurrences of the same response key can coexist as
 * separate scopes (GraphQL OR). Optional type condition keeps concrete arms
 * valid under abstract parents.
 *
 * GraphQL allows each directive once per location, so a second `@include` or
 * `@skip` goes on a fragment nested inside the first (GraphQL AND).
 */
export function wrapFieldWithSkipIncludeGates(
  field: FieldNode,
  typeConditionName?: string,
): SelectionNode {
  const gates = (field.directives ?? []).filter(isSkipOrIncludeDirective);
  if (!gates.length) {
    return field;
  }
  const nonGates = (field.directives ?? []).filter(d => !isSkipOrIncludeDirective(d));
  const outer: DirectiveNode[] = [];
  const nested: DirectiveNode[] = [];
  const seen = new Set<string>();
  for (const gate of gates) {
    const key = skipIncludeGateKey(gate);
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);
    (outer.some(d => d.name.value === gate.name.value) ? nested : outer).push(gate);
  }
  return {
    kind: Kind.INLINE_FRAGMENT,
    typeCondition: typeConditionName
      ? {
          kind: Kind.NAMED_TYPE,
          name: { kind: Kind.NAME, value: typeConditionName },
        }
      : undefined,
    directives: outer,
    selectionSet: wrapSelectionsWithGateDirectives(
      [
        {
          ...field,
          directives: nonGates.length ? nonGates : undefined,
        },
      ],
      nested,
    ),
  };
}

/**
 * Strip remnant fields already covered by available / @provides, recursively.
 * A composite name present in available (`edges { node { source { upc } } }`)
 * must not drop a remnant with deeper uncovered leaves
 * (`edges { node { source { author { name } } } }`).
 */
export function stripCoveredRemnantField(
  field: FieldNode,
  availableAtLevel: readonly SelectionNode[],
  providedLeaves: ReadonlySet<string>,
  providedSelectionSet: SelectionSetNode | undefined,
  forTypeName: string | undefined,
  schema: GraphQLSchema | undefined,
): FieldNode | null {
  if (field.name.value === '__typename') {
    return field;
  }
  if (!field.selectionSet) {
    if (providedLeaves.has(field.name.value)) {
      return null;
    }
    // Leaf covered when available has the same field name at this level
    // (with or without a selection set).
    for (const a of availableAtLevel) {
      if (a.kind === Kind.FIELD && a.name.value === field.name.value) {
        return null;
      }
      if (a.kind === Kind.INLINE_FRAGMENT) {
        for (const f of a.selectionSet.selections) {
          if (f.kind === Kind.FIELD && f.name.value === field.name.value) {
            return null;
          }
        }
      }
    }
    return field;
  }
  const availableUnder = selectionsUnderFieldName(availableAtLevel, field.name.value);
  const childProvidesSs = getNestedProvidesSelectionSet(
    providedSelectionSet
      ? {
          parentTypeName: forTypeName ?? '',
          parentFieldName: field.name.value,
          providedSelectionSet,
        }
      : undefined,
    field.name.value,
    forTypeName,
    schema,
  );
  const childProvided = childProvidesSs
    ? fieldNamesFromProvidesSelectionSet(childProvidesSs, forTypeName, schema)
    : new Set<string>();
  const remaining: SelectionNode[] = [];
  for (const nested of field.selectionSet.selections) {
    if (nested.kind === Kind.INLINE_FRAGMENT || nested.kind === Kind.FRAGMENT_SPREAD) {
      remaining.push(nested);
      continue;
    }
    if (nested.kind !== Kind.FIELD) {
      continue;
    }
    const stripped = stripCoveredRemnantField(
      nested,
      availableUnder,
      childProvided,
      childProvidesSs,
      forTypeName,
      schema,
    );
    if (stripped) {
      remaining.push(stripped);
    }
  }
  if (!remaining.some(n => n.kind !== Kind.FIELD || n.name.value !== '__typename')) {
    return null;
  }
  return { ...field, selectionSet: selectionSetOf(remaining) };
}

/**
 * Wrap selections in nested inline fragments (one gate per location) so an
 * occurrence's `@include`/`@skip` stays on its subfields after Island/root merge.
 */
export function wrapSelectionsWithGateDirectives(
  selections: readonly SelectionNode[],
  dirs: readonly DirectiveNode[],
): SelectionSetNode {
  let set = selectionSetOf(selections);
  for (let i = dirs.length - 1; i >= 0; i--) {
    set = {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.INLINE_FRAGMENT,
          directives: [dirs[i]!],
          selectionSet: set,
        },
      ],
    };
  }
  return set;
}

/** Re-apply original field `@skip`/`@include` onto a DPB/collectSubFields result. */
export function restampSkipIncludeFromOriginals(
  selectionSet: SelectionSetNode,
  originals: FieldNode[],
): SelectionSetNode {
  // Multiple originals per response key (badge @include($a) + badge @include($b)):
  // GraphQL AND of directives on one field cannot express OR across occurrences.
  // Leave the field ungated here — node/Island runIf carries the OR.
  const byKey = new Map<string, FieldNode[]>();
  for (const f of originals) {
    const k = f.alias?.value ?? f.name.value;
    const list = byKey.get(k);
    if (list) {
      list.push(f);
    } else {
      byKey.set(k, [f]);
    }
  }
  let changed = false;
  const selections = selectionSet.selections.map(sel => {
    if (sel.kind !== Kind.FIELD) {
      return sel;
    }
    const origs = byKey.get(sel.alias?.value ?? sel.name.value);
    if (!origs?.length) {
      return sel;
    }
    const gateIds = new Set(
      origs.map(o =>
        directivesIdentity(
          (o.directives ?? []).filter(d => d.name.value === 'skip' || d.name.value === 'include'),
        ),
      ),
    );
    if (gateIds.size > 1) {
      return sel;
    }
    const orig = origs[0]!;
    const gates = (orig.directives ?? []).filter(
      d => d.name.value === 'skip' || d.name.value === 'include',
    );
    if (!gates.length) {
      return sel;
    }
    const existingKeys = new Set(
      (sel.directives ?? [])
        .filter(d => d.name.value === 'skip' || d.name.value === 'include')
        .map(skipIncludeGateKey),
    );
    const extra = gates.filter(g => !existingKeys.has(skipIncludeGateKey(g)));
    if (!extra.length) {
      return sel;
    }
    changed = true;
    return { ...sel, directives: [...(sel.directives ?? []), ...extra] };
  });
  return changed ? selectionSetOf(selections) : selectionSet;
}
