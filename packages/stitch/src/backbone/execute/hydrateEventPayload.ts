import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  type FieldNode,
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type SelectionNode,
} from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { resolveLocalFieldResult } from '../../resolveLocalFieldResult.js';

/**
 * Shallow own-property copy that keeps prototype, symbols and non-enumerable
 * annotations (ExternalObject markers) and drops frozen / read-only flags, so
 * hydration can write into an event-owned record without touching the
 * publisher's object (shared across subscribers by in-memory pubsubs).
 */
export function cloneRecord(value: Record<string, unknown>): Record<string, unknown> {
  const out = Object.create(Object.getPrototypeOf(value));
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key)!;
    descriptor.configurable = true;
    if ('value' in descriptor) {
      descriptor.writable = true;
    }
    Object.defineProperty(out, key, descriptor);
  }
  return out;
}

function hasOwn(value: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(value, key);
}

/**
 * Hydrate a plain payload (e.g. a pubsub event) against the stitched schema:
 * missing-field merge for merged return types (payload leaves win), then
 * recurse into nested selections like the gateway default resolver would.
 * Nothing here knows about pubsub or `@resolveTo`; `info.returnType` and
 * `info.fieldNodes` describe where the payload sits in the operation.
 */
export function hydrateEventPayload(
  value: unknown,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
  stitchingInfo: StitchingInfo,
): MaybePromise<unknown> {
  const returnTypeName = getNamedType(info.returnType).name;
  const provided = stitchingInfo.localFields?.get(returnTypeName);
  return handleMaybePromise(
    () =>
      stitchingInfo.mergedTypes[returnTypeName] != null
        ? resolveLocalFieldResult(value, context, info, stitchingInfo, provided)
        : value,
    hydrated => hydrateNestedSelections(hydrated, context, info, stitchingInfo),
  );
}

function hydrateNestedSelections(
  value: unknown,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
  stitchingInfo: StitchingInfo,
): MaybePromise<unknown> {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    // resolveLocalFieldResult maps lists to per-item (possibly pending) values.
    const settle = (items: unknown[]): MaybePromise<unknown[]> => {
      const mapped = items.map(item => hydrateNestedSelections(item, context, info, stitchingInfo));
      return mapped.some(isPromise) ? Promise.all(mapped) : mapped;
    };
    return value.some(isPromise) ? Promise.all(value).then(settle) : settle(value);
  }
  if (isPromise(value)) {
    return value;
  }

  const concreteType = resolveConcreteType(
    info.schema,
    getNamedType(info.returnType),
    value as Record<string, unknown>,
  );
  if (concreteType == null) {
    return value;
  }
  const objectValue = value as Record<string, unknown>;
  const fieldNodes = collectCompositeFieldNodes(
    info.fieldNodes.flatMap(fieldNode => fieldNode.selectionSet?.selections ?? []),
    concreteType,
    info,
  );
  const fields = concreteType.getFields();
  const payloadKeyOf = (fieldNode: FieldNode): string | undefined => {
    const responseKey = fieldNode.alias?.value ?? fieldNode.name.value;
    // Publishers cannot know subscriber aliases: payload is keyed by schema
    // field name, the alias only names the response position.
    return hasOwn(objectValue, responseKey)
      ? responseKey
      : hasOwn(objectValue, fieldNode.name.value)
        ? fieldNode.name.value
        : undefined;
  };
  const selectionsPerPayloadKey = new Map<string, number>();
  for (const fieldNode of fieldNodes) {
    const payloadKey = payloadKeyOf(fieldNode);
    if (payloadKey != null) {
      selectionsPerPayloadKey.set(payloadKey, (selectionsPerPayloadKey.get(payloadKey) ?? 0) + 1);
    }
  }
  const writes: Array<[string, unknown]> = [];
  let chain: MaybePromise<void>;
  for (const fieldNode of fieldNodes) {
    const field = fields[fieldNode.name.value];
    if (field == null) {
      continue;
    }
    const responseKey = fieldNode.alias?.value ?? fieldNode.name.value;
    const payloadKey = payloadKeyOf(fieldNode);
    if (payloadKey == null || objectValue[payloadKey] == null) {
      continue;
    }
    // One selection per payload field: replace the field itself, so another
    // selection's schema-field-name fallback never reads an alias-keyed
    // hydrated value. Several selections share the payload field (aliases):
    // each gets its own response key so they cannot overwrite each other.
    const writeKey = selectionsPerPayloadKey.get(payloadKey) === 1 ? payloadKey : responseKey;
    const nestedInfo = buildNestedSubscribeInfo(
      info,
      fieldNode,
      concreteType,
      field.type,
      responseKey,
    );
    const previous = chain;
    chain = handleMaybePromise(
      () => previous,
      () =>
        handleMaybePromise(
          () => hydrateEventPayload(objectValue[payloadKey], context, nestedInfo, stitchingInfo),
          hydrated => {
            if (hydrated !== objectValue[payloadKey]) {
              writes.push([writeKey, hydrated]);
            }
          },
        ),
    );
  }
  return handleMaybePromise(
    () => chain,
    () => {
      if (!writes.length) {
        return objectValue;
      }
      const owned = cloneRecord(objectValue);
      for (const [key, hydrated] of writes) {
        owned[key] = hydrated;
      }
      return owned;
    },
  );
}

/**
 * Concrete object type of an event record: the declared object type, or the
 * event's `__typename` when the field returns an interface / union. Without a
 * usable `__typename`, interfaces fall back to their own fields; unions yield
 * nothing to walk.
 */
function resolveConcreteType(
  schema: GraphQLSchema,
  declared: GraphQLNamedType,
  value: Record<string, unknown>,
): GraphQLObjectType | GraphQLInterfaceType | undefined {
  if (isObjectType(declared)) {
    return declared;
  }
  if (!isAbstractType(declared)) {
    return undefined;
  }
  const typename = value.__typename;
  if (typeof typename === 'string') {
    const candidate = schema.getType(typename);
    if (isObjectType(candidate) && schema.isSubType(declared, candidate)) {
      return candidate;
    }
  }
  return isInterfaceType(declared) ? declared : undefined;
}

function fragmentApplies(
  schema: GraphQLSchema,
  typeConditionName: string | undefined,
  concreteType: GraphQLObjectType | GraphQLInterfaceType,
): boolean {
  if (typeConditionName == null) {
    return true;
  }
  const condition = schema.getType(typeConditionName);
  if (condition == null) {
    return false;
  }
  if (condition === concreteType) {
    return true;
  }
  if (isObjectType(concreteType)) {
    return isAbstractType(condition) && schema.isSubType(condition, concreteType);
  }
  return (
    isInterfaceType(condition) && concreteType.getInterfaces().some(i => i.name === condition.name)
  );
}

/**
 * Composite field selections (response key deduped, sub-selections merged)
 * that apply to the event's concrete type, flattening fragments.
 */
function collectCompositeFieldNodes(
  selections: readonly SelectionNode[],
  concreteType: GraphQLObjectType | GraphQLInterfaceType,
  info: GraphQLResolveInfo,
  into = new Map<string, FieldNode>(),
): FieldNode[] {
  for (const selection of selections) {
    if (selection.kind === Kind.FIELD) {
      if (selection.selectionSet == null) {
        continue;
      }
      const responseKey = selection.alias?.value ?? selection.name.value;
      const existing = into.get(responseKey);
      into.set(
        responseKey,
        existing?.selectionSet == null
          ? selection
          : {
              ...existing,
              selectionSet: {
                kind: Kind.SELECTION_SET,
                selections: [
                  ...existing.selectionSet.selections,
                  ...selection.selectionSet.selections,
                ],
              },
            },
      );
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      if (fragmentApplies(info.schema, selection.typeCondition?.name.value, concreteType)) {
        collectCompositeFieldNodes(selection.selectionSet.selections, concreteType, info, into);
      }
    } else {
      const fragment = info.fragments[selection.name.value];
      if (
        fragment != null &&
        fragmentApplies(info.schema, fragment.typeCondition.name.value, concreteType)
      ) {
        collectCompositeFieldNodes(fragment.selectionSet.selections, concreteType, info, into);
      }
    }
  }
  return [...into.values()];
}

function buildNestedSubscribeInfo(
  parentInfo: GraphQLResolveInfo,
  fieldNode: FieldNode,
  parentType: GraphQLObjectType | GraphQLInterfaceType,
  returnType: GraphQLOutputType,
  responseKey: string,
): GraphQLResolveInfo {
  return {
    ...parentInfo,
    fieldName: fieldNode.name.value,
    fieldNodes: [fieldNode],
    returnType,
    // ResolveInfo.parentType is typed as object; interface parents still work at runtime.
    parentType: parentType as GraphQLObjectType,
    path: {
      prev: parentInfo.path,
      key: responseKey,
      typename: parentType.name,
    },
  };
}
