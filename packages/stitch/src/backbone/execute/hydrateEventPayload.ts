import {
  getNamedType,
  getNullableType,
  GraphQLError,
  isAbstractType,
  isInterfaceType,
  isLeafType,
  isListType,
  isNonNullType,
  isObjectType,
  type FieldNode,
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';
import { getVariableValues, type StitchingInfo } from '@graphql-tools/delegate';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { resolveLocalFieldResult } from '../../resolveLocalFieldResult.js';
import { readResolveToConfigForTypeField } from '../plan/resolveTo/interfaceInherit.js';
import type { PathSegment, StitchHydrateSelection, StitchPlanNode } from '../types.js';
import { collectHydrateFields, fieldNodeFromHydrateSelection } from './hydrateProgram.js';
import { resolveAbstractObjectType } from './resolveAbstractType.js';
import { readRuntimeTypename, RUNTIME_TYPENAME, writeRuntimeTypename } from './runtimeTypename.js';

export { readRuntimeTypename, RUNTIME_TYPENAME, writeRuntimeTypename } from './runtimeTypename.js';

function pathKeys(path: { prev?: any; key: string | number } | undefined): Array<string | number> {
  const keys: Array<string | number> = [];
  let current = path;
  while (current) {
    keys.unshift(current.key);
    current = current.prev;
  }
  return keys;
}

/**
 * Private marker for stamp / abstract-type failures. Must not use
 * `extensions.code`: hop errors may already carry public codes such as
 * `UPSTREAM_UNAVAILABLE` and must stay on the terminal path.
 */
const TYPE_RESOLUTION_MARKER = Symbol.for('graphql-tools.stitch.typeResolutionError');

export function isTypeResolutionError(error: unknown): boolean {
  return (
    error instanceof GraphQLError &&
    (error as { [TYPE_RESOLUTION_MARKER]?: boolean })[TYPE_RESOLUTION_MARKER] === true
  );
}

function markTypeResolutionError(error: GraphQLError): GraphQLError {
  if ((error as { [TYPE_RESOLUTION_MARKER]?: boolean })[TYPE_RESOLUTION_MARKER] !== true) {
    Object.defineProperty(error, TYPE_RESOLUTION_MARKER, {
      value: true,
      enumerable: false,
      configurable: true,
    });
  }
  return error;
}

function locateTypeError(
  error: unknown,
  path: ReadonlyArray<string | number>,
  nodes?: ReadonlyArray<FieldNode>,
): GraphQLError {
  if (error instanceof GraphQLError) {
    // Prefer a newly supplied path when the prior error had none or a shorter
    // path (list callers append indices after an inner stamp failure).
    const useNewPath =
      path.length > 0 &&
      (error.path == null || error.path.length === 0 || path.length > error.path.length);
    if (!useNewPath && error.path != null && error.path.length > 0) {
      return markTypeResolutionError(error);
    }
    return markTypeResolutionError(
      new GraphQLError(error.message, {
        nodes: error.nodes ?? nodes,
        source: error.source,
        positions: error.positions,
        path: path.length ? [...path] : error.path != null ? [...error.path] : [],
        originalError: error.originalError ?? error,
        // Preserve any public extensions.code (e.g. UPSTREAM_UNAVAILABLE).
        extensions: error.extensions,
      }),
    );
  }
  return markTypeResolutionError(
    new GraphQLError(error instanceof Error ? error.message : String(error), {
      nodes,
      path: [...path],
      originalError: error instanceof Error ? error : undefined,
    }),
  );
}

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
 * Tracks response keys populated on cloned event records by
 * `hydrateNestedSelections` (mapping `responseKey -> schemaFieldName`), so
 * preparation reuses a selection's hydrated slot even when its alias shadows
 * another schema field on the concrete type.
 */
const hydratedSlotSourceByObject = new WeakMap<object, Map<string, string>>();

/** Schema field name that hydrated a response key, when that key is an alias. */
export function getHydratedSlotSource(
  objectValue: object,
  responseKey: string,
): string | undefined {
  return hydratedSlotSourceByObject.get(objectValue)?.get(responseKey);
}

/**
 * Resolve which payload property supplies `fieldNode` on `objectValue`.
 * Publishers key payloads by schema field name, not subscriber aliases; an
 * alias that names a different schema field on the concrete type must read its
 * own schema field rather than the unrelated shadowed property, unless
 * hydration already populated that response slot for this selection.
 */
function selectEventPayloadKey(
  objectValue: Record<string, unknown>,
  selection: StitchHydrateSelection,
  fields: Record<string, unknown>,
): string | undefined {
  const fieldName = selection.fieldName ?? '';
  const responseKey = selection.responseKey ?? fieldName;
  if (
    hydratedSlotSourceByObject.get(objectValue)?.get(responseKey) === fieldName &&
    hasOwn(objectValue, responseKey)
  ) {
    return responseKey;
  }
  const shadowsSchemaField = responseKey !== fieldName && fields[responseKey] != null;
  if (!shadowsSchemaField && hasOwn(objectValue, responseKey)) {
    return responseKey;
  }
  return hasOwn(objectValue, fieldName) ? fieldName : undefined;
}

/**
 * Snapshot sibling selections whose schema field name matches a response key
 * about to be overwritten on `target` (following transitive shadowing chains
 * such as `details: review` + `review: details` + `other: review`).
 */
function snapshotShadowedSiblings(
  source: Record<string, unknown>,
  target: Record<string, unknown>,
  initialKeys: readonly string[],
  allFields: readonly StitchHydrateSelection[],
  fields: Record<string, unknown>,
  recordedSlots?: Map<string, string>,
): void {
  const queue = [...initialKeys];
  const processed = new Set<string>();
  const sourceSlots = hydratedSlotSourceByObject.get(source);
  for (let i = 0; i < queue.length; i++) {
    const overwrittenKey = queue[i]!;
    if (processed.has(overwrittenKey)) {
      continue;
    }
    processed.add(overwrittenKey);
    for (const other of allFields) {
      const otherFieldName = other.fieldName ?? '';
      const otherResponseKey = other.responseKey ?? otherFieldName;
      if (otherFieldName !== overwrittenKey || otherResponseKey === overwrittenKey) {
        continue;
      }
      const otherShadowsSchemaField = fields[otherResponseKey] != null;
      const alreadyOwnedForOther =
        sourceSlots?.get(otherResponseKey) === other.fieldName ||
        (!otherShadowsSchemaField && hasOwn(target, otherResponseKey));
      if (alreadyOwnedForOther) {
        continue;
      }
      const otherSourceKey = selectEventPayloadKey(source, other, fields);
      defineDataProperty(
        target,
        otherResponseKey,
        otherSourceKey != null ? source[otherSourceKey] : null,
      );
      if (recordedSlots != null) {
        recordedSlots.set(otherResponseKey, other.fieldName ?? '');
      }
      if (fields[otherResponseKey] != null && !processed.has(otherResponseKey)) {
        queue.push(otherResponseKey);
      }
    }
  }
}

/**
 * Define an own writable data property on a cloned event record without
 * invoking any getter-only accessor copied from the publisher's object.
 */
export function defineDataProperty(
  target: Record<string, unknown>,
  key: string,
  value: unknown,
): void {
  const existing = Object.getOwnPropertyDescriptor(target, key);
  if (existing?.writable && !existing.configurable) {
    Object.defineProperty(target, key, { value });
    return;
  }
  Object.defineProperty(target, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

export type StampEventTypenameOptions = {
  alwaysClone?: boolean;
  stampConcrete?: boolean;
  /**
   * Indices already walked under `info.path` for nested lists
   * (`events[1][0]` -> `[1, 0]`).
   */
  pathIndices?: ReadonlyArray<string | number>;
  /**
   * Collect path-located errors for nullable list items that failed typing.
   * `pathIndices` is relative to `info.path` (nested list indices only).
   */
  onItemError?: (pathIndices: ReadonlyArray<string | number>, error: unknown) => void;
};

/**
 * Stamp a resolved `__typename` onto event payload records (single objects or
 * nested lists) without mutating publisher-owned objects. Concrete fields stamp
 * their declared type when `stampConcrete` is enabled; abstract fields consult
 * schema `resolveType` / `isTypeOf` so typeless events work across hydration,
 * guarded hops, and projection.
 */
export function stampEventTypename(
  payload: unknown,
  fieldType: GraphQLOutputType | undefined,
  schema: GraphQLSchema,
  context: unknown,
  info: GraphQLResolveInfo,
  opts?: StampEventTypenameOptions,
): MaybePromise<unknown> {
  if (payload == null || typeof payload !== 'object') {
    return payload;
  }
  const named = fieldType == null ? undefined : getNamedType(fieldType);
  // Leaf payloads (a Date for a custom scalar, JSON objects) go to their
  // serializer as published: a record copy would lose internal slots.
  if (named != null && isLeafType(named)) {
    return payload;
  }
  if (Array.isArray(payload)) {
    const listType = fieldType != null ? getNullableType(fieldType) : undefined;
    const itemType =
      listType != null && isListType(listType) ? (listType.ofType as GraphQLOutputType) : fieldType;
    const itemNonNull = itemType != null && isNonNullType(itemType);
    const parentIndices = opts?.pathIndices ?? [];
    let changed = false;
    const mapped: unknown[] = [];
    try {
      for (let index = 0; index < payload.length; index++) {
        const item = payload[index];
        const itemPath = [...parentIndices, index];
        try {
          const next = stampEventTypename(item, itemType, schema, context, info, {
            ...opts,
            pathIndices: itemPath,
          });
          if (next !== item) {
            changed = true;
          }
          mapped.push(next);
        } catch (error) {
          // Pending promises are observed by the outer catch on early exit, or
          // by Promise.all when the loop completes. Do not rescan here.
          const located = locateTypeError(error, [
            ...(info.path ? pathKeys(info.path) : []),
            ...itemPath,
          ]);
          if (itemNonNull) {
            throw located;
          }
          opts?.onItemError?.(itemPath, located);
          changed = true;
          mapped.push(null);
        }
      }
    } catch (error) {
      // Observe promises already produced so a later sync throw cannot leave
      // their rejections unhandled (Node default terminates on those).
      void Promise.allSettled(mapped.filter(isPromise));
      throw error;
    }
    if (mapped.some(isPromise)) {
      return Promise.all(
        mapped.map((entry, index) => {
          const itemPath = [...parentIndices, index];
          return isPromise(entry)
            ? entry.then(undefined, error => {
                const located = locateTypeError(error, [
                  ...(info.path ? pathKeys(info.path) : []),
                  ...itemPath,
                ]);
                if (itemNonNull) {
                  throw located;
                }
                opts?.onItemError?.(itemPath, located);
                return null;
              })
            : entry;
        }),
      );
    }
    return changed || opts?.alwaysClone ? mapped : payload;
  }
  if (isPromise(payload)) {
    return payload;
  }
  const obj = payload as Record<string, unknown>;
  if (readRuntimeTypename(obj) != null || named == null) {
    return opts?.alwaysClone ? cloneRecord(obj) : obj;
  }
  if (isObjectType(named) && !isAbstractType(named)) {
    if (!opts?.stampConcrete) {
      return opts?.alwaysClone ? cloneRecord(obj) : obj;
    }
    const owned = cloneRecord(obj);
    writeRuntimeTypename(owned, named.name);
    return owned;
  }
  if (isAbstractType(named)) {
    return handleMaybePromise(
      () => resolveAbstractObjectType(schema, named, obj, context, info),
      concrete => {
        if (concrete != null) {
          const owned = cloneRecord(obj);
          writeRuntimeTypename(owned, concrete.name);
          return owned;
        }
        return opts?.alwaysClone ? cloneRecord(obj) : obj;
      },
      // Leave path empty here so list callers can attach item indices.
      err => {
        throw locateTypeError(err, []);
      },
    );
  }
  return opts?.alwaysClone ? cloneRecord(obj) : obj;
}

export type HydrateEventPayloadOptions = {
  /**
   * Record path-located type-resolution failures (nullable fields / list
   * items) without rejecting the hydration promise.
   */
  onTypeError?: (error: GraphQLError) => void;
};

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
  fieldNodesByField?: Record<string, Record<string, FieldNode[]>>,
  opts?: HydrateEventPayloadOptions,
  hydrateProgram?: readonly StitchHydrateSelection[],
  hydrateDepPrograms?: Record<string, Record<string, StitchHydrateSelection[]>>,
): MaybePromise<unknown> {
  const returnType = getNamedType(info.returnType);
  const shouldMerge =
    stitchingInfo.mergedTypes[returnType.name] != null || isAbstractType(returnType);
  const stampOpts: StampEventTypenameOptions | undefined =
    opts?.onTypeError != null
      ? {
          onItemError: (pathIndices, error) => {
            opts.onTypeError!(
              locateTypeError(error, [...(info.path ? pathKeys(info.path) : []), ...pathIndices]),
            );
          },
        }
      : undefined;
  return handleMaybePromise(
    () => {
      if (!isAbstractType(returnType)) {
        return value;
      }
      return handleMaybePromise(
        () => stampEventTypename(value, info.returnType, info.schema, context, info, stampOpts),
        stamped => stamped,
        err => {
          const located = locateTypeError(err, info.path ? pathKeys(info.path) : []);
          if (isNonNullType(info.returnType)) {
            throw located;
          }
          opts?.onTypeError?.(located);
          return null;
        },
      );
    },
    typedValue =>
      handleMaybePromise(
        () =>
          shouldMerge
            ? resolveLocalFieldResult(
                typedValue,
                context,
                info,
                stitchingInfo,
                stitchingInfo.localFields,
                fieldNodesByField,
              )
            : typedValue,
        hydrated =>
          handleMaybePromise(
            () =>
              hydrateNestedSelections(
                hydrated,
                context,
                info,
                stitchingInfo,
                fieldNodesByField,
                opts,
                hydrateProgram,
                hydrateDepPrograms,
              ),
            ok => ok,
            err => {
              if (isTypeResolutionError(err) && !isNonNullType(info.returnType)) {
                opts?.onTypeError?.(locateTypeError(err, info.path ? pathKeys(info.path) : []));
                return null;
              }
              throw err;
            },
          ),
      ),
  );
}

function hydrateNestedSelections(
  value: unknown,
  context: Record<string, any>,
  info: GraphQLResolveInfo,
  stitchingInfo: StitchingInfo,
  fieldNodesByField?: Record<string, Record<string, FieldNode[]>>,
  opts?: HydrateEventPayloadOptions,
  hydrateProgram?: readonly StitchHydrateSelection[],
  hydrateDepPrograms?: Record<string, Record<string, StitchHydrateSelection[]>>,
): MaybePromise<unknown> {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    // resolveLocalFieldResult maps lists to per-item (possibly pending) values.
    // Each item must extend `info.path` with its index so nested stamps report
    // `newEvents[0].related[1]` as ['newEvents', 0, 'related', 1], not
    // ['newEvents', 'related', 1]. Collect in a loop so a later sync throw
    // still observes promises started for earlier items.
    const itemType = info.returnType != null ? getNullableType(info.returnType) : undefined;
    const listItemType =
      itemType != null && isListType(itemType)
        ? (itemType.ofType as GraphQLOutputType)
        : info.returnType;
    const itemNonNull = listItemType != null && isNonNullType(listItemType);
    const settle = (items: unknown[]): MaybePromise<unknown[]> => {
      const mapped: unknown[] = [];
      try {
        for (let index = 0; index < items.length; index++) {
          const itemInfo: GraphQLResolveInfo = {
            ...info,
            // Advance wrappers so NonNull list items absorb nested failures
            // correctly (e.g. events: [Outer!] with subject: Subject!).
            returnType: listItemType ?? info.returnType,
            path: {
              prev: info.path,
              key: index,
              typename: undefined,
            },
          };
          try {
            mapped.push(
              hydrateNestedSelections(
                items[index],
                context,
                itemInfo,
                stitchingInfo,
                fieldNodesByField,
                opts,
                hydrateProgram,
                hydrateDepPrograms,
              ),
            );
          } catch (error) {
            // Pending promises are observed by the outer catch on early exit,
            // or by Promise.all when the loop completes. Do not rescan here.
            if (isTypeResolutionError(error) && !itemNonNull) {
              opts?.onTypeError?.(
                locateTypeError(error, itemInfo.path ? pathKeys(itemInfo.path) : []),
              );
              mapped.push(null);
              continue;
            }
            throw error;
          }
        }
      } catch (error) {
        void Promise.allSettled(mapped.filter(isPromise));
        throw error;
      }
      if (!mapped.some(isPromise)) {
        return mapped;
      }
      return Promise.all(
        mapped.map((entry, index) =>
          isPromise(entry)
            ? entry.then(undefined, error => {
                if (isTypeResolutionError(error) && !itemNonNull) {
                  opts?.onTypeError?.(
                    locateTypeError(error, info.path ? [...pathKeys(info.path), index] : [index]),
                  );
                  return null;
                }
                throw error;
              })
            : entry,
        ),
      );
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
  const compositeMap = new Map<string, StitchHydrateSelection>();
  if (hydrateProgram != null) {
    for (const selection of collectHydrateFields(
      hydrateProgram,
      concreteType,
      info.schema,
      (info.variableValues ?? {}) as Record<string, unknown>,
      undefined,
      true,
    )) {
      compositeMap.set(selection.responseKey ?? selection.fieldName ?? '', selection);
    }
  }
  // Also walk composite dependencies of selected gateway-local fields (e.g.
  // non-merged Product with `review: { id }` where `Product.authorSummary`
  // reads `{root.review.authorId}`), keeping ordinary non-merged fields on the
  // no-merge path.
  const localFieldNames = stitchingInfo.localFields?.get(concreteType.name);
  if (localFieldNames?.size) {
    const fieldDeps =
      fieldNodesByField?.[concreteType.name] ??
      stitchingInfo.fieldNodesByField?.[concreteType.name];
    if (fieldDeps != null) {
      const selectedFields =
        hydrateProgram != null
          ? collectHydrateFields(
              hydrateProgram,
              concreteType,
              info.schema,
              (info.variableValues ?? {}) as Record<string, unknown>,
              undefined,
              false,
            )
          : [];
      for (const sel of selectedFields) {
        const fieldName = sel.fieldName ?? '';
        if (!localFieldNames.has(fieldName)) {
          continue;
        }
        const deps = fieldDeps[fieldName];
        if (deps?.length) {
          const depProgram = hydrateDepPrograms?.[concreteType.name]?.[fieldName];
          if (depProgram != null) {
            for (const selection of collectHydrateFields(
              depProgram,
              concreteType,
              info.schema,
              (info.variableValues ?? {}) as Record<string, unknown>,
              undefined,
              true,
            )) {
              const key = selection.responseKey ?? selection.fieldName ?? '';
              if (!compositeMap.has(key)) {
                compositeMap.set(key, selection);
              }
            }
          }
        }
      }
    }
  }
  const selections = [...compositeMap.values()];
  const fields = concreteType.getFields();
  const payloadKeyOf = (selection: StitchHydrateSelection): string | undefined =>
    selectEventPayloadKey(objectValue, selection, fields);
  const selectionsPerPayloadKey = new Map<string, number>();
  for (const selection of selections) {
    const payloadKey = payloadKeyOf(selection);
    if (payloadKey != null) {
      selectionsPerPayloadKey.set(payloadKey, (selectionsPerPayloadKey.get(payloadKey) ?? 0) + 1);
    }
  }
  const responseKeys = new Set(
    selections.map(selection => selection.responseKey ?? selection.fieldName ?? ''),
  );
  const writes: Array<[string, string, unknown]> = [];
  let chain: MaybePromise<void>;
  for (const selection of selections) {
    const fieldName = selection.fieldName ?? '';
    const field = fields[fieldName];
    // Skip fields planned as first-class `@resolveTo` hops (including when the
    // directive lives only on an implemented interface field).
    if (field == null || readResolveToConfigForTypeField(concreteType, fieldName) != null) {
      continue;
    }
    const responseKey = selection.responseKey ?? fieldName;
    const payloadKey = payloadKeyOf(selection);
    if (payloadKey == null || objectValue[payloadKey] == null) {
      continue;
    }
    // One selection per payload field: replace the field itself, so another
    // selection's schema-field-name fallback never reads an alias-keyed
    // hydrated value. Several selections share the payload field (aliases):
    // each gets its own response key so they cannot overwrite each other.
    // When the sole payload key is itself another selection's response key
    // (`details: review` + `other: details`), write under the response key so
    // the schema-field write cannot replace the aliased hydrated slot.
    const writeKey =
      selectionsPerPayloadKey.get(payloadKey) === 1 &&
      !(payloadKey !== responseKey && responseKeys.has(payloadKey))
        ? payloadKey
        : responseKey;
    const nestedInfo = buildNestedSubscribeInfo(
      info,
      selection,
      concreteType,
      field.type,
      responseKey,
    );
    const previous = chain;
    chain = handleMaybePromise(
      () => previous,
      () =>
        handleMaybePromise(
          () =>
            hydrateEventPayload(
              objectValue[payloadKey],
              context,
              nestedInfo,
              stitchingInfo,
              fieldNodesByField,
              opts,
              hydrateProgram == null
                ? undefined
                : hydrateProgramChildren(hydrateProgram, selection),
              hydrateDepPrograms,
            ),
          hydrated => {
            if (hydrated !== objectValue[payloadKey]) {
              writes.push([writeKey, fieldName, hydrated]);
            }
          },
          err => {
            // Absorb nested type-resolution failures at the nearest nullable
            // field. Hop / source-read failures keep their rejection so the
            // subscription can terminate.
            if (!isTypeResolutionError(err)) {
              throw err;
            }
            const located = locateTypeError(err, nestedInfo.path ? pathKeys(nestedInfo.path) : [], [
              fieldNodeFromHydrateSelection(selection),
            ]);
            if (isNonNullType(field.type)) {
              throw located;
            }
            opts?.onTypeError?.(located);
            writes.push([writeKey, fieldName, null]);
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
      const existingSlots = hydratedSlotSourceByObject.get(objectValue);
      let hydratedSlots = existingSlots ? new Map(existingSlots) : undefined;
      const shadowedAliasKeys: string[] = [];
      for (const [key, fieldName] of writes) {
        if (key !== fieldName && fields[key] != null) {
          shadowedAliasKeys.push(key);
        }
      }
      if (shadowedAliasKeys.length) {
        hydratedSlots ??= new Map();
        const allFields =
          hydrateProgram != null
            ? collectHydrateFields(
                hydrateProgram,
                concreteType,
                info.schema,
                (info.variableValues ?? {}) as Record<string, unknown>,
                undefined,
                false,
              )
            : [];
        snapshotShadowedSiblings(
          objectValue,
          owned,
          shadowedAliasKeys,
          allFields,
          fields,
          hydratedSlots,
        );
      }
      const runtimeTypename = readRuntimeTypename(owned);
      for (const [key, fieldName, hydrated] of writes) {
        defineDataProperty(owned, key, hydrated);
        if (key !== fieldName) {
          (hydratedSlots ??= new Map()).set(key, fieldName);
        }
        // Aliased `__typename: child` overwrites the string discriminator on
        // the response key; restore it on RUNTIME_TYPENAME so guards and
        // `kind: __typename` still see the concrete parent type.
        if (key === '__typename' && fieldName !== '__typename' && runtimeTypename != null) {
          Object.defineProperty(owned, RUNTIME_TYPENAME, {
            value: runtimeTypename,
            writable: true,
            enumerable: false,
            configurable: true,
          });
        }
      }
      if (hydratedSlots?.size) {
        hydratedSlotSourceByObject.set(owned, hydratedSlots);
      }
      return owned;
    },
    err => {
      // NonNull child type failure under a nullable parent field: null this
      // object so the subscription stays open.
      if (isTypeResolutionError(err) && !isNonNullType(info.returnType)) {
        opts?.onTypeError?.(locateTypeError(err, info.path ? pathKeys(info.path) : []));
        return null;
      }
      throw err;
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
  const typename = readRuntimeTypename(value);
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
function hydrateProgramChildren(
  program: readonly StitchHydrateSelection[],
  wanted: StitchHydrateSelection,
): StitchHydrateSelection[] | undefined {
  for (const selection of program) {
    if (
      selection.kind === 'field' &&
      selection.responseKey === wanted.responseKey &&
      selection.fieldName === wanted.fieldName
    ) {
      return selection.children;
    }
    if (selection.children) {
      const nested = hydrateProgramChildren(selection.children, wanted);
      if (nested != null) {
        return nested;
      }
    }
  }
  return undefined;
}

function buildNestedSubscribeInfo(
  parentInfo: GraphQLResolveInfo,
  selection: StitchHydrateSelection,
  parentType: GraphQLObjectType | GraphQLInterfaceType,
  returnType: GraphQLOutputType,
  responseKey: string,
): GraphQLResolveInfo {
  return {
    ...parentInfo,
    fieldName: selection.fieldName ?? responseKey,
    fieldNodes: [fieldNodeFromHydrateSelection(selection)],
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

type PathTrie = Map<string, PathTrie>;

function collectTopContinueFlattenPaths(node: StitchPlanNode, out: PathSegment[][]): void {
  if (node.kind === 'Fetch' || node.kind === 'Island') {
    if (node.flattenPaths?.length) {
      out.push(...node.flattenPaths);
    }
    return;
  }
  if (node.kind === 'BatchFetch') {
    for (const alias of node.aliases) {
      out.push(...alias.flattenPaths);
    }
    return;
  }
  if (node.kind === 'Parallel' || node.kind === 'Sequence') {
    for (const child of node.nodes) {
      collectTopContinueFlattenPaths(child, out);
    }
    return;
  }
  if (node.kind === 'Condition') {
    if (node.ifClause) {
      collectTopContinueFlattenPaths(node.ifClause, out);
    }
    if (node.elseClause) {
      collectTopContinueFlattenPaths(node.elseClause, out);
    }
  }
}

function cloneWritableValue(value: unknown, declaredType: GraphQLNamedType | undefined): unknown {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(item => cloneWritableValue(item, declaredType));
  }
  if (declaredType != null && isLeafType(declaredType)) {
    return value;
  }
  const owned = cloneRecord(value as Record<string, unknown>);
  if (
    typeof owned.__typename !== 'string' &&
    declaredType != null &&
    isObjectType(declaredType) &&
    !isAbstractType(declaredType)
  ) {
    defineDataProperty(owned, '__typename', declaredType.name);
  }
  return owned;
}

/**
 * Prepare event payload parents along paths targeted by `Subscription.continue`
 * hops: ensure nested objects/arrays are event-owned writable clones (never
 * mutating frozen or shared publisher payloads) and materialize aliased parent
 * keys from schema field names without colliding with sibling selections.
 */
export function prepareEventParentsForContinue(
  data: Record<string, any>,
  responseKey: string,
  continueNode: StitchPlanNode,
  info: GraphQLResolveInfo,
  hydrateProgram?: readonly StitchHydrateSelection[],
): void {
  const rootValue = data[responseKey];
  if (rootValue == null || typeof rootValue !== 'object') {
    return;
  }
  const flattenPaths: PathSegment[][] = [];
  collectTopContinueFlattenPaths(continueNode, flattenPaths);
  const trie: PathTrie = new Map();
  for (const fp of flattenPaths) {
    if (fp.length <= 1 || fp[0] !== responseKey) {
      continue;
    }
    let cursor = trie;
    for (let i = 1; i < fp.length; i++) {
      const seg = String(fp[i]);
      let next = cursor.get(seg);
      if (!next) {
        next = new Map();
        cursor.set(seg, next);
      }
      cursor = next;
    }
  }
  if (!trie.size) {
    return;
  }

  const walk = (
    value: unknown,
    declaredType: GraphQLNamedType | undefined,
    needed: PathTrie,
    program: readonly StitchHydrateSelection[] | undefined = hydrateProgram,
  ): unknown => {
    if (value == null || typeof value !== 'object') {
      return value;
    }
    if (Array.isArray(value)) {
      return value.map(item => walk(item, declaredType, needed, program));
    }
    if (!needed.size) {
      return cloneWritableValue(value, declaredType);
    }
    const obj = value as Record<string, unknown>;
    const concreteType =
      declaredType != null ? resolveConcreteType(info.schema, declaredType, obj) : undefined;
    const owned = cloneRecord(obj);
    if (concreteType == null) {
      return owned;
    }
    if (typeof owned.__typename !== 'string' && isObjectType(concreteType)) {
      defineDataProperty(owned, '__typename', concreteType.name);
    }
    const compositeFields =
      program == null
        ? []
        : collectHydrateFields(
            program,
            concreteType,
            info.schema,
            (info.variableValues ?? {}) as Record<string, unknown>,
            undefined,
            true,
          );
    const byResponseKey = new Map<string, StitchHydrateSelection>();
    for (const selection of compositeFields) {
      byResponseKey.set(selection.responseKey ?? selection.fieldName ?? '', selection);
    }
    const allFields =
      program == null
        ? []
        : collectHydrateFields(
            program,
            concreteType,
            info.schema,
            (info.variableValues ?? {}) as Record<string, unknown>,
            undefined,
            false,
          );
    const fields = concreteType.getFields();

    // Snapshot sibling selections whose schema field name matches an alias
    // response key we are about to write (or clear when the aliased source is
    // missing), so schema-field fallback in projection never reads the aliased
    // or cleared slot.
    const overwrittenKeys: string[] = [];
    for (const childResponseKey of needed.keys()) {
      const childNode = byResponseKey.get(childResponseKey);
      if (childNode == null || childResponseKey === (childNode.fieldName ?? '')) {
        continue;
      }
      const shadowsSchemaField = fields[childResponseKey] != null;
      if (
        !shadowsSchemaField &&
        (hasOwn(obj, childResponseKey) || !hasOwn(obj, childNode.fieldName ?? ''))
      ) {
        continue;
      }
      overwrittenKeys.push(childResponseKey);
    }
    if (overwrittenKeys.length) {
      snapshotShadowedSiblings(obj, owned, overwrittenKeys, allFields, fields);
    }

    for (const [childResponseKey, grandChildren] of needed) {
      const childNode = byResponseKey.get(childResponseKey);
      if (childNode == null) {
        continue;
      }
      const schemaField = fields[childNode.fieldName ?? ''];
      if (schemaField == null) {
        continue;
      }
      const shadowsSchemaField =
        childResponseKey !== (childNode.fieldName ?? '') && fields[childResponseKey] != null;
      const sourceKey = selectEventPayloadKey(obj, childNode, fields);
      const sourceVal = sourceKey != null ? obj[sourceKey] : undefined;
      if (sourceVal == null) {
        if (shadowsSchemaField) {
          defineDataProperty(owned, childResponseKey, null);
        }
        continue;
      }
      const childNamedType = getNamedType(schemaField.type);
      defineDataProperty(
        owned,
        childResponseKey,
        grandChildren.size
          ? walk(
              sourceVal,
              childNamedType,
              grandChildren,
              program == null || childNode == null
                ? undefined
                : hydrateProgramChildren(program, childNode),
            )
          : cloneWritableValue(sourceVal, childNamedType),
      );
    }
    return owned;
  };

  data[responseKey] = walk(
    rootValue,
    info.returnType != null ? getNamedType(info.returnType) : undefined,
    trie,
  );
}
