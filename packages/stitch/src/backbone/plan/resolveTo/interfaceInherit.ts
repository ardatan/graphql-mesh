import {
  isInterfaceType,
  isObjectType,
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
} from 'graphql';
import {
  readResolveToConfig,
  readResolveToDirectiveArgs,
  resolveToAliasErrors,
  type ResolveToPlanConfig,
} from './config.js';

type ObjectOrInterface = GraphQLObjectType | GraphQLInterfaceType;

function fieldOnType(
  parentType: ObjectOrInterface | undefined | null,
  fieldName: string,
): GraphQLField<any, any> | undefined {
  if (!parentType || !(isObjectType(parentType) || isInterfaceType(parentType))) {
    return undefined;
  }
  return parentType.getFields()[fieldName];
}

/**
 * Walk implemented interfaces for the same field name when the concrete field
 * has no `@resolveTo`. Matches Mesh v1 `inheritResolversFromInterfaces` for
 * gateway-local fields declared on the interface only.
 */
function interfaceFieldsForName(
  parentType: ObjectOrInterface,
  fieldName: string,
): Array<GraphQLField<any, any>> {
  if (!isObjectType(parentType)) {
    return [];
  }
  const out: Array<GraphQLField<any, any>> = [];
  for (const iface of parentType.getInterfaces()) {
    const field = iface.getFields()[fieldName];
    if (field) {
      out.push(field);
    }
  }
  return out;
}

/** Raw `@resolveTo` args from the field, else the same field on an implemented interface. */
export function readResolveToDirectiveArgsForTypeField(
  parentType: ObjectOrInterface | undefined | null,
  fieldName: string,
): Record<string, unknown> | undefined {
  const field = fieldOnType(parentType, fieldName);
  const own = readResolveToDirectiveArgs(field);
  if (own || !parentType) {
    return own;
  }
  for (const ifaceField of interfaceFieldsForName(parentType, fieldName)) {
    const inherited = readResolveToDirectiveArgs(ifaceField);
    if (inherited) {
      return inherited;
    }
  }
  return undefined;
}

/**
 * `@resolveTo` plan config for a local field on `parentType`, falling back to
 * the same field on implemented interfaces when the concrete field omits it.
 */
export function readResolveToConfigForTypeField(
  parentType: ObjectOrInterface | undefined | null,
  fieldName: string,
  locationLabel?: string,
): ResolveToPlanConfig | undefined {
  const label = locationLabel ?? (parentType ? `field ${parentType.name}.${fieldName}` : 'field');
  const field = fieldOnType(parentType, fieldName);
  const own = readResolveToConfig(field, label);
  if (own || !parentType) {
    return own;
  }
  for (const ifaceField of interfaceFieldsForName(parentType, fieldName)) {
    const inherited = readResolveToConfig(ifaceField, label);
    if (inherited) {
      return inherited;
    }
  }
  return undefined;
}

/** Alias diagnostics for the field, with the same interface `@resolveTo` fallback. */
export function resolveToAliasErrorsForTypeField(
  parentType: ObjectOrInterface | undefined | null,
  fieldName: string,
  locationLabel: string,
): string[] {
  const field = fieldOnType(parentType, fieldName);
  const own = field ? resolveToAliasErrors(field, locationLabel) : [];
  if (own.length || readResolveToDirectiveArgs(field) || !parentType) {
    return own;
  }
  for (const ifaceField of interfaceFieldsForName(parentType, fieldName)) {
    if (!readResolveToDirectiveArgs(ifaceField)) {
      continue;
    }
    return resolveToAliasErrors(ifaceField, locationLabel);
  }
  return [];
}
