import {
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';

/**
 * Whether a fragment/type condition `cond` covers selections for `typeName`.
 * `... on Toy` does not cover interface `Product`; `... on Product` covers
 * concrete `Book` when Book implements Product.
 */
export function fragmentConditionCoversType(
  cond: string,
  typeName: string,
  schema: GraphQLSchema,
): boolean {
  if (cond === typeName) {
    return true;
  }
  const condType = schema.getType(cond);
  const target = schema.getType(typeName);
  if (!condType || !target) {
    return false;
  }
  // Fragment on an abstract type covers `typeName` when every runtime value of
  // `typeName` matches that abstract (subtype / same abstract).
  if (isAbstractType(condType) && (isObjectType(target) || isInterfaceType(target))) {
    return schema.isSubType(condType, target);
  }
  // Concrete fragment only covers that exact concrete parent.
  return false;
}

/** Response keys that land on the same object (fields + nested type conditions). */
export function collectObjectResponseKeys(
  selectionSet: SelectionSetNode,
  fragments?: Record<string, FragmentDefinitionNode>,
  seenSpreads?: Set<string>,
): Set<string> {
  const names = new Set<string>();
  const seen = seenSpreads ?? new Set<string>();
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      names.add(sel.alias?.value ?? sel.name.value);
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      for (const n of collectObjectResponseKeys(sel.selectionSet, fragments, seen)) {
        names.add(n);
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD && fragments) {
      const name = sel.name.value;
      if (seen.has(name)) {
        continue;
      }
      const frag = fragments[name];
      if (!frag) {
        continue;
      }
      seen.add(name);
      for (const n of collectObjectResponseKeys(frag.selectionSet, fragments, seen)) {
        names.add(n);
      }
    }
  }
  return names;
}

/**
 * True when response key `keyName` is already used by a *different* field
 * (e.g. client `upc: name`). Same-field selections (`upc` / `... on Toy { upc }`)
 * are not collisions.
 */
export function responseKeyTakenByDifferentField(
  selectionSet: SelectionSetNode,
  keyName: string,
  fragments?: Record<string, FragmentDefinitionNode>,
  seenSpreads?: Set<string>,
): boolean {
  const seen = seenSpreads ?? new Set<string>();
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      const responseKey = sel.alias?.value ?? sel.name.value;
      if (responseKey === keyName && sel.name.value !== keyName) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (responseKeyTakenByDifferentField(sel.selectionSet, keyName, fragments, seen)) {
        return true;
      }
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD && fragments) {
      const name = sel.name.value;
      if (seen.has(name)) {
        continue;
      }
      const frag = fragments[name];
      if (!frag) {
        continue;
      }
      seen.add(name);
      if (responseKeyTakenByDifferentField(frag.selectionSet, keyName, fragments, seen)) {
        return true;
      }
    }
  }
  return false;
}

export function allocateStitchKeyResponseName(
  fieldName: string,
  usedResponseNames: Set<string>,
): string {
  if (!usedResponseNames.has(fieldName)) {
    usedResponseNames.add(fieldName);
    return fieldName;
  }
  let i = 0;
  let candidate: string;
  do {
    candidate = `__stitch_key_${fieldName}_${i++}`;
  } while (usedResponseNames.has(candidate));
  usedResponseNames.add(candidate);
  return candidate;
}
