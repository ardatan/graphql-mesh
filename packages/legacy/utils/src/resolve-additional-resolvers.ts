import { dset } from 'dset';
import type {
  GraphQLNamedType,
  GraphQLObjectType,
  GraphQLResolveInfo,
  GraphQLSchema,
  GraphQLType,
  SelectionSetNode,
} from 'graphql';
import {
  getNamedType,
  getNullableType,
  isAbstractType,
  isInterfaceType,
  isListType,
  isObjectType,
  Kind,
} from 'graphql';
import lodashGet from 'lodash.get';
import toPath from 'lodash.topath';
import type { PubSub } from '@graphql-hive/pubsub';
import { process } from '@graphql-mesh/cross-helpers';
import {
  applyPubSubSelection,
  normalizeResolveToArgs,
  toPubSubTopicKey,
  type PubSubOperationDirectiveArgs,
} from '@graphql-mesh/json-selection';
import type { MeshContext } from '@graphql-mesh/runtime';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import { type ImportFn, type YamlConfig } from '@graphql-mesh/types';
import type { IResolvers } from '@graphql-tools/utils';
import { parseSelectionSet } from '@graphql-tools/utils';
import { handleMaybePromise, mapAsyncIterator } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import { loadFromModuleExportExpression } from './load-from-module-export-expression.js';
import { withFilter } from './with-filter.js';

function getTypeByPath(type: GraphQLType, path: string[]): GraphQLNamedType {
  if ('ofType' in type) {
    return getTypeByPath(getNamedType(type), path);
  }
  if (path.length === 0) {
    return getNamedType(type);
  }
  if (!('getFields' in type)) {
    throw new Error(`${type} cannot have a path ${path.join('.')}`);
  }
  const fieldMap = type.getFields();
  const currentFieldName = path[0];
  // Might be an index of an array
  if (!Number.isNaN(parseInt(currentFieldName))) {
    return getTypeByPath(type, path.slice(1));
  }
  const field = fieldMap[currentFieldName];
  if (!field?.type) {
    throw new Error(`${type}.${currentFieldName} is not a valid field.`);
  }
  return getTypeByPath(field.type, path.slice(1));
}

function ensurePathInSelectionSet(
  selectionSet: SelectionSetNode | undefined,
  path: string[],
): SelectionSetNode {
  if (path.length === 0) {
    return (
      selectionSet ?? {
        kind: Kind.SELECTION_SET,
        selections: [],
      }
    );
  }

  const [head, ...rest] = path;
  const selections = selectionSet?.selections ? [...selectionSet.selections] : [];
  // Reuse an existing field even if it has @skip/@include (or other directives).
  // Appending a second bare field with the same name would violate GraphQL field merging.
  const existingField = selections.find(
    selection => selection.kind === Kind.FIELD && !selection.alias && selection.name.value === head,
  );

  if (existingField && existingField.kind === Kind.FIELD) {
    if (rest.length === 0) {
      return {
        kind: Kind.SELECTION_SET,
        selections,
      };
    }
    const nestedSelectionSet = ensurePathInSelectionSet(existingField.selectionSet, rest);
    return {
      kind: Kind.SELECTION_SET,
      selections: selections.map(selection =>
        selection === existingField
          ? {
              ...existingField,
              selectionSet: nestedSelectionSet,
            }
          : selection,
      ),
    };
  }

  const newField = (
    rest.length === 0
      ? {
          kind: Kind.FIELD,
          name: {
            kind: Kind.NAME,
            value: head,
          },
        }
      : {
          kind: Kind.FIELD,
          name: {
            kind: Kind.NAME,
            value: head,
          },
          selectionSet: ensurePathInSelectionSet(undefined, rest),
        }
  ) as (typeof selections)[number];

  return {
    kind: Kind.SELECTION_SET,
    selections: [...selections, newField],
  };
}

function generateSelectionSetFactory(
  schema: GraphQLSchema,
  additionalResolver:
    | YamlConfig.AdditionalStitchingBatchResolverObject
    | YamlConfig.AdditionalStitchingResolverObject,
) {
  const valueKeyField =
    'valueKeyField' in additionalResolver ? additionalResolver.valueKeyField : undefined;
  const valueKeyPath = valueKeyField ? toPath(valueKeyField) : undefined;

  const ensureValueKeyField = (subtree: SelectionSetNode | undefined): SelectionSetNode => {
    if (!valueKeyPath?.length) {
      return (
        subtree ?? {
          kind: Kind.SELECTION_SET,
          selections: [],
        }
      );
    }
    return ensurePathInSelectionSet(subtree, valueKeyPath);
  };

  if (additionalResolver.sourceSelectionSet) {
    return () => ensureValueKeyField(parseSelectionSet(additionalResolver.sourceSelectionSet));
    // If result path provided without a selectionSet
  } else if (additionalResolver.result) {
    const resultPath = toPath(additionalResolver.result);
    let abstractResultTypeName: string | undefined;

    // `info.schema` is the gateway/supergraph schema. Encapsulate (and similar
    // transforms) keep the real source field as an @inaccessible copy such as
    // `_encapsulated_<name>_<field>`, which federation then strips from the
    // supergraph. Selection-set wrapping from `result` still works without that
    // field; we only need its type when the projected path is abstract.
    const sourceType = schema.getType(additionalResolver.sourceTypeName);
    const sourceField =
      sourceType && (isObjectType(sourceType) || isInterfaceType(sourceType))
        ? sourceType.getFields()[additionalResolver.sourceFieldName]
        : undefined;
    const resultFieldType = sourceField?.type
      ? getTypeByPath(sourceField.type, resultPath)
      : undefined;

    if (resultFieldType && isAbstractType(resultFieldType)) {
      if (additionalResolver.resultType) {
        abstractResultTypeName = additionalResolver.resultType;
      } else {
        const targetType = schema.getType(additionalResolver.targetTypeName) as GraphQLObjectType;
        const targetTypeFields = targetType.getFields();
        const targetField = targetTypeFields[additionalResolver.targetFieldName];
        const targetFieldType = getNamedType(targetField.type);
        abstractResultTypeName = targetFieldType?.name;
      }
      if (abstractResultTypeName !== resultFieldType.name) {
        const abstractResultType = schema.getType(abstractResultTypeName);
        if (
          (isInterfaceType(abstractResultType) || isObjectType(abstractResultType)) &&
          !schema.isSubType(resultFieldType, abstractResultType)
        ) {
          throw new Error(
            `${additionalResolver.sourceTypeName}.${
              additionalResolver.sourceFieldName
            }.${resultPath.join('.')} doesn't implement ${abstractResultTypeName}.}`,
          );
        }
      }
    }

    return (subtree: SelectionSetNode) => {
      let finalSelectionSet = ensureValueKeyField(subtree);
      let isLastResult = true;
      const resultPathReversed = [...resultPath].reverse();
      for (const pathElem of resultPathReversed) {
        // Ensure the path elem is not array index
        if (Number.isNaN(parseInt(pathElem))) {
          if (
            isLastResult &&
            abstractResultTypeName &&
            resultFieldType &&
            abstractResultTypeName !== resultFieldType.name
          ) {
            finalSelectionSet = {
              kind: Kind.SELECTION_SET,
              selections: [
                {
                  kind: Kind.INLINE_FRAGMENT,
                  typeCondition: {
                    kind: Kind.NAMED_TYPE,
                    name: {
                      kind: Kind.NAME,
                      value: abstractResultTypeName,
                    },
                  },
                  selectionSet: finalSelectionSet,
                },
              ],
            };
          }
          finalSelectionSet = {
            kind: Kind.SELECTION_SET,
            selections: [
              {
                // we create a wrapping AST Field
                kind: Kind.FIELD,
                name: {
                  kind: Kind.NAME,
                  value: pathElem,
                },
                // Inside the field selection
                selectionSet: finalSelectionSet,
              },
            ],
          };
          isLastResult = false;
        }
      }
      return finalSelectionSet;
    };
  } else if (valueKeyPath?.length) {
    return (subtree: SelectionSetNode) => ensureValueKeyField(subtree);
  }
  return undefined;
}

function generateValuesFromResults(resultExpression: string): (result: any) => any {
  return function valuesFromResults(result: any): any {
    if (Array.isArray(result)) {
      return result.map(valuesFromResults);
    }
    return lodashGet(result, resultExpression);
  };
}

function generateValuesFromResultsByKey(
  valueKeyField: string,
  resultExpression: string | undefined,
  isListReturnType: boolean,
): (results: any, keys?: readonly any[]) => any {
  const extractResult = resultExpression ? generateValuesFromResults(resultExpression) : undefined;

  return function valuesFromResults(results: any, keys: readonly any[] = []): any[] {
    const extracted = extractResult ? extractResult(results) : results;
    const items = Array.isArray(extracted) ? extracted : extracted == null ? [] : [extracted];

    const matchesByKey = new Map<any, any[]>();
    for (const item of items) {
      if (item == null) {
        continue;
      }
      const resultKey = lodashGet(item, valueKeyField);
      if (resultKey == null) {
        continue;
      }
      const bucket = matchesByKey.get(resultKey);
      if (bucket) {
        bucket.push(item);
      } else {
        matchesByKey.set(resultKey, [item]);
      }
    }

    return keys.map(key => {
      const matches = matchesByKey.get(key);
      if (isListReturnType) {
        return matches ?? [];
      }
      return matches?.[0] ?? null;
    });
  };
}

export interface PubSubOperationOptions extends PubSubOperationDirectiveArgs {
  pubsub?: PubSub;
}

/**
 * Map a pubsub bus payload with optional JSONSelection (`selection`) or legacy
 * dotted `result` path (`valuesFromResults`). `selection` wins when both are set.
 */
/**
 * Flatten a delivery view for resolve/publish:
 * - Keep the delivery view on the prototype so getters, non-enumerable fields,
 *   and nearer-layer masks stay readable for `result` / valuesFromResults
 *   mappers (no eager accessor evaluation while building the snapshot).
 * - Own-copy inherited enumerable data properties so JSON.stringify (Gateway
 *   Router Runtime `_entities` representations) keeps key fields that lived
 *   only on the prototype of `Object.create(event)`.
 * - Treat every nearer own name as shadowed even when not copied, so a
 *   non-enumerable mask on a republished delivery is not overwritten by an
 *   enumerable field farther up the chain (filter and mapper stay aligned).
 */
function snapshotDeliveryData(view: object): Record<string, unknown> {
  const out: Record<string, unknown> = Object.create(view) as Record<string, unknown>;
  const shadowed = new Set<string>();
  let current: object | null = view;
  while (current && current !== Object.prototype) {
    for (const key of Object.getOwnPropertyNames(current)) {
      if (shadowed.has(key) || Object.prototype.hasOwnProperty.call(out, key)) {
        continue;
      }
      // Nearer descriptor wins for lookup even when we do not own-copy it.
      shadowed.add(key);
      const desc = Object.getOwnPropertyDescriptor(current, key);
      // Enumerable data only — leave getters / non-enumerable on the chain.
      // defineProperty: assignment throws when the inherited event property is
      // non-writable (e.g. Object.freeze on a plain-object bus event).
      if (desc && desc.enumerable && 'value' in desc) {
        Object.defineProperty(out, key, {
          value: desc.value,
          writable: true,
          enumerable: true,
          configurable: true,
        });
      }
    }
    current = Object.getPrototypeOf(current);
  }
  return out;
}

export function mapPubSubPayload(
  payload: unknown,
  opts: {
    selection?: string;
    valuesFromResults?: (result: any) => any;
    /** GraphQL parent for `$this` (same as `@connect`). Defaults to `{}`. */
    thisValue?: unknown;
    args?: Record<string, any>;
    context?: unknown;
    env?: Record<string, string | undefined>;
  },
): unknown {
  if (opts.selection) {
    return applyPubSubSelection(opts.selection, payload, {
      thisValue: opts.thisValue,
      args: opts.args,
      context: opts.context,
      env: opts.env ?? process.env,
    });
  }
  // Flatten delivery views before mappers and bare returns. `createObjectDelivery`
  // uses `Object.create(event)` so keys live on the prototype; callers that wrap
  // then `JSON.stringify` (Gateway Router Runtime `_entities` representations)
  // would otherwise drop inherited key fields.
  const data =
    payload !== null &&
    typeof payload === 'object' &&
    getPubSubDeliveryRegistry().objectParent.has(payload)
      ? snapshotDeliveryData(payload)
      : payload;
  if (opts.valuesFromResults) {
    return opts.valuesFromResults(data);
  }
  return data;
}

/**
 * Subscribe deliveries carry setup parent without shared context/operation slots
 * for ordinary plain objects, and without spoofable event markers:
 * - Primitives: privately provenance-tracked bag (WeakSet on globalThis so CJS/ESM
 *   share one registry).
 * - Plain objects: per-delivery `Object.create(event)` view (no property copy, so
 *   non-enumerable metadata and getters stay on the original; no eager getter
 *   evaluation). Parent is stored in the shared registry for that view.
 * - Class instances: yielded raw (private-field getters); parent is queued per
 *   event for this delivery and falls back to context / `info.operation` after a
 *   successful subscribe.
 * Only primitive bags are normalized before `filterBy`. Object delivery views are
 * left as published so edits/redactions on a republished view are preserved.
 */
export type PubSubEventBag = {
  readonly parent: unknown;
  readonly payload: unknown;
};

type PubSubDeliveryRegistry = {
  /** Primitive bags and plain-object delivery views created by this package. */
  readonly created: WeakSet<object>;
  /** Setup parent for plain-object delivery views. */
  readonly objectParent: WeakMap<object, unknown>;
  /** Per-event FIFO of setup parents for raw class-instance deliveries. */
  readonly classParentQueues: WeakMap<object, unknown[]>;
  /** Class-instance fallback after successful subscribe. */
  readonly parentByContext: WeakMap<object, unknown>;
  readonly parentByOperation: WeakMap<object, unknown>;
};

const PUBSUB_DELIVERY_REGISTRY = Symbol.for('@graphql-mesh/utils.pubsubDeliveryRegistry');

function getPubSubDeliveryRegistry(): PubSubDeliveryRegistry {
  const globalStore = globalThis as typeof globalThis & {
    [PUBSUB_DELIVERY_REGISTRY]?: PubSubDeliveryRegistry;
  };
  let registry = globalStore[PUBSUB_DELIVERY_REGISTRY];
  if (!registry) {
    registry = {
      created: new WeakSet(),
      objectParent: new WeakMap(),
      classParentQueues: new WeakMap(),
      parentByContext: new WeakMap(),
      parentByOperation: new WeakMap(),
    };
    globalStore[PUBSUB_DELIVERY_REGISTRY] = registry;
  }
  return registry;
}

export function isPubSubEventBag(value: unknown): value is PubSubEventBag {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  const registry = getPubSubDeliveryRegistry();
  if (!registry.created.has(value) || registry.objectParent.has(value)) {
    return false;
  }
  return 'parent' in value && 'payload' in value;
}

function isPlainObjectEvent(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function createPubSubEventBag(parent: unknown, payload: unknown): PubSubEventBag {
  const bag: PubSubEventBag = {
    parent: parent ?? {},
    payload,
  };
  getPubSubDeliveryRegistry().created.add(bag);
  return bag;
}

function createObjectDelivery(parent: unknown, event: object): object {
  // Distinct view per subscriber: original stays the prototype (non-enumerable
  // props and getters remain there; constructing the view does not read them).
  const delivery = Object.create(event) as object;
  const registry = getPubSubDeliveryRegistry();
  registry.created.add(delivery);
  registry.objectParent.set(delivery, parent ?? {});
  return delivery;
}

function normalizeBusPayload(payload: unknown): unknown {
  // Only primitive bags are expanded for filterBy. Object delivery views stay as
  // published so a republished/edited view is not replaced by the original event.
  if (isPubSubEventBag(payload)) {
    return payload.payload;
  }
  return payload;
}

function pushClassInstanceParent(event: object, parent: unknown) {
  const registry = getPubSubDeliveryRegistry();
  let queue = registry.classParentQueues.get(event);
  if (!queue) {
    queue = [];
    registry.classParentQueues.set(event, queue);
  }
  queue.push(parent);
}

function takeClassInstanceParent(
  event: object,
  context: unknown,
  info?: GraphQLResolveInfo,
): unknown {
  const queue = getPubSubDeliveryRegistry().classParentQueues.get(event);
  if (queue?.length) {
    return queue.shift();
  }
  return lookupSetupParent(context, info);
}

function wrapBusDelivery(setupParent: unknown, event: unknown): unknown {
  if (event !== null && typeof event === 'object') {
    const registry = getPubSubDeliveryRegistry();
    if (registry.objectParent.has(event) || isPlainObjectEvent(event)) {
      // New view for first-time plain objects and for republished delivery views.
      return createObjectDelivery(setupParent, event);
    }
    pushClassInstanceParent(event, setupParent);
    return event;
  }
  return createPubSubEventBag(setupParent, event);
}

function rememberSetupParent(
  context: unknown,
  info: GraphQLResolveInfo | undefined,
  setupParent: unknown,
) {
  const registry = getPubSubDeliveryRegistry();
  if (context !== null && typeof context === 'object') {
    registry.parentByContext.set(context, setupParent);
  }
  const operation = info?.operation;
  if (operation != null && typeof operation === 'object') {
    registry.parentByOperation.set(operation, setupParent);
  }
}

function lookupSetupParent(context: unknown, info?: GraphQLResolveInfo): unknown {
  const registry = getPubSubDeliveryRegistry();
  if (context !== null && typeof context === 'object' && registry.parentByContext.has(context)) {
    return registry.parentByContext.get(context);
  }
  const operation = info?.operation;
  if (
    operation != null &&
    typeof operation === 'object' &&
    registry.parentByOperation.has(operation)
  ) {
    return registry.parentByOperation.get(operation);
  }
  return {};
}

export type PubSubResolveSource = {
  payload: unknown;
  thisValue: unknown;
  topicRoot: unknown;
};

/**
 * Split a subscription-root `@pubsubOperation` resolve source into bus payload /
 * setup parent / topic root. Ordinary nested fields must not call this — use the
 * GraphQL parent argument as `$this` instead.
 *
 * Plain-object delivery views carry their own setup parent. Class instances take
 * the next queued parent for that event (fallback: success-time context/operation).
 */
export function getPubSubResolveSource(
  event: unknown,
  context?: unknown,
  info?: GraphQLResolveInfo,
): PubSubResolveSource {
  if (isPubSubEventBag(event)) {
    return {
      payload: event.payload,
      thisValue: event.parent,
      topicRoot: event.payload,
    };
  }
  if (event !== null && typeof event === 'object') {
    const registry = getPubSubDeliveryRegistry();
    if (registry.objectParent.has(event)) {
      return {
        // Use the yielded view so own-property edits on a republished delivery stick.
        payload: event,
        thisValue: registry.objectParent.get(event),
        topicRoot: event,
      };
    }
    if (!isPlainObjectEvent(event)) {
      return {
        payload: event,
        thisValue: takeClassInstanceParent(event, context, info),
        topicRoot: event,
      };
    }
  }
  return {
    payload: event,
    thisValue: lookupSetupParent(context, info),
    topicRoot: event,
  };
}

export type PubSubOperationResolverOptions = PubSubOperationOptions & {
  /**
   * When true (Subscription-root fields), `$this` is the subscribe-time setup
   * parent. When false (ordinary object fields), `$this` is the immediate GraphQL
   * parent and subscribe-parent maps are ignored.
   */
  useSubscribeParent?: boolean;
};

export function getResolverForPubSubOperation(
  opts: PubSubOperationResolverOptions,
  valuesFromResults?: (result: any) => any,
) {
  const pubsubTopic = opts.pubsubTopic;
  const useSubscribeParent = opts.useSubscribeParent !== false;
  // Prefer an explicit mapper; otherwise build the legacy dotted `result` path
  // so Connect / subgraph callers that only set `opts.result` still project.
  const resolveFromResults =
    valuesFromResults ?? (opts.result ? generateValuesFromResults(opts.result) : undefined);
  const subscribeFromBus = function subscriber(
    root: any,
    args: Record<string, any>,
    context: MeshContext,
    info: GraphQLResolveInfo,
  ): MaybePromise<AsyncIterator<any>> {
    const resolverData = { root, args, context, info, env: process.env };
    const topic = toPubSubTopicKey(stringInterpolator.parse(pubsubTopic, resolverData));
    if (topic === undefined) {
      throw new Error(
        `pubsubTopic "${pubsubTopic}" resolved to undefined; provide the missing args or use an explicit topic string`,
      );
    }
    const ps = context?.pubsub || opts?.pubsub;
    return ps.subscribe(topic)[Symbol.asyncIterator]();
  };
  // Normalize republished bags/copies to their payload before filterBy; wrap after.
  let subscribeFn: typeof subscribeFromBus = (root, args, context, info) =>
    handleMaybePromise(
      () => subscribeFromBus(root, args, context, info),
      iterator => mapAsyncIterator(iterator, normalizeBusPayload),
    );
  if (opts.filterBy) {
    let filterFunction: any;
    try {
      // eslint-disable-next-line no-new-func
      filterFunction = new Function('root', 'args', 'context', 'info', `return ${opts.filterBy};`);
    } catch (e) {
      throw new Error(
        `Error while parsing filterBy expression "${opts.filterBy}" in additional subscription resolver: ${e.message}`,
      );
    }
    subscribeFn = withFilter(subscribeFn as any, filterFunction);
  }

  return {
    // Plain-object deliveries are per-subscriber copies with private parent meta.
    // Class instances stay raw. Primitives use privately tracked bags. filterBy runs
    // on normalized payloads; wrapping happens after a successful subscribe.
    subscribe: (
      root: any,
      args: Record<string, any>,
      context: MeshContext,
      info: GraphQLResolveInfo,
    ) => {
      const setupParent = root ?? {};
      return handleMaybePromise(
        () => subscribeFn(root, args, context, info),
        iterator => {
          // Only a successful bus subscribe may own the class-instance parent slot.
          rememberSetupParent(context, info, setupParent);
          return mapAsyncIterator(iterator, (payload: unknown) =>
            wrapBusDelivery(setupParent, payload),
          );
        },
      );
    },
    resolve: (
      event: unknown,
      args?: Record<string, any>,
      context?: unknown,
      info?: GraphQLResolveInfo,
    ) => {
      const { payload, thisValue } = useSubscribeParent
        ? getPubSubResolveSource(event, context, info)
        : { payload: event, thisValue: event ?? {} };
      return mapPubSubPayload(payload, {
        selection: opts.selection,
        valuesFromResults: resolveFromResults,
        thisValue,
        args,
        context,
        env: process.env,
      });
    },
  };
}

export function resolveAdditionalResolversWithoutImport(
  additionalResolver:
    | YamlConfig.AdditionalStitchingResolverObject
    | YamlConfig.AdditionalSubscriptionObject
    | YamlConfig.AdditionalStitchingBatchResolverObject,
  pubsub?: PubSub,
): IResolvers {
  if (
    !('pubsubTopic' in additionalResolver) ||
    additionalResolver.sourceName ||
    (additionalResolver as { subgraph?: string }).subgraph
  ) {
    const locationLabel = `field ${additionalResolver.targetTypeName}.${additionalResolver.targetFieldName}`;
    const { config, errors } = normalizeResolveToArgs(
      additionalResolver as unknown as Record<string, unknown>,
      locationLabel,
    );
    if (errors.length) {
      throw new Error(errors.join('\n'));
    }
    if (config) {
      // Only overlay defined normalized fields. Assigning `keysArg: undefined`
      // would make `'keysArg' in additionalResolver` true and take the batch path.
      const overlay: Record<string, unknown> = {};
      const setIfDefined = (key: string, value: unknown) => {
        if (value !== undefined) {
          overlay[key] = value;
        }
      };
      setIfDefined('sourceName', config.sourceName);
      setIfDefined('sourceTypeName', config.sourceTypeName);
      setIfDefined('sourceFieldName', config.sourceFieldName);
      setIfDefined('sourceArgs', config.sourceArgs);
      setIfDefined('additionalArgs', config.additionalArgs);
      setIfDefined('result', config.result);
      setIfDefined('resultType', config.resultType);
      setIfDefined('sourceSelectionSet', config.sourceSelectionSet);
      setIfDefined('requiredSelectionSet', config.requiredSelectionSet);
      setIfDefined('keyField', config.keyField);
      setIfDefined('keysArg', config.keysArg);
      setIfDefined('valueKeyField', config.valueKeyField);
      additionalResolver = { ...additionalResolver, ...overlay } as typeof additionalResolver;
    }
  }
  const baseOptions: any = {
    valuesFromResults: additionalResolver.result
      ? generateValuesFromResults(additionalResolver.result)
      : undefined,
  };
  if ('pubsubTopic' in additionalResolver) {
    const { subscribe, resolve } = getResolverForPubSubOperation(
      {
        pubsubTopic: additionalResolver.pubsubTopic,
        pubsub,
        filterBy: additionalResolver.filterBy,
        result: additionalResolver.result,
        selection: additionalResolver.selection,
      },
      baseOptions.valuesFromResults,
    );
    return {
      [additionalResolver.targetTypeName]: {
        [additionalResolver.targetFieldName]: {
          subscribe: (...args: Parameters<typeof subscribe>) => {
            // pubsub emits the raw value, but graphql-js passes each subscription event through the root
            // field resolver and expects the event to be shaped like { [fieldName]: value }
            return handleMaybePromise(
              () => subscribe(...args),
              iterator =>
                mapAsyncIterator(iterator, payload => ({
                  [additionalResolver.targetFieldName]: payload,
                })),
            );
          },
          resolve: (payload, ...args) =>
            resolve(payload[additionalResolver.targetFieldName], ...args),
        },
      },
    };
  } else if ('keysArg' in additionalResolver) {
    return {
      [additionalResolver.targetTypeName]: {
        [additionalResolver.targetFieldName]: {
          selectionSet:
            additionalResolver.requiredSelectionSet || `{ ${additionalResolver.keyField} }`,
          resolve: async (root: any, args: any, context: any, info: any) => {
            if (!baseOptions.selectionSet) {
              baseOptions.selectionSet = generateSelectionSetFactory(
                info.schema,
                additionalResolver,
              );
            }
            if (
              additionalResolver.valueKeyField &&
              baseOptions.valuesFromResultsByKeyReturnType !== info.returnType
            ) {
              baseOptions.valuesFromResults = generateValuesFromResultsByKey(
                additionalResolver.valueKeyField,
                additionalResolver.result,
                isListType(getNullableType(info.returnType)),
              );
              baseOptions.valuesFromResultsByKeyReturnType = info.returnType;
            }
            const resolverData = { root, args, context, info, env: process.env };
            const targetArgs: any = {};
            for (const argPath in additionalResolver.additionalArgs || {}) {
              const value = additionalResolver.additionalArgs[argPath];
              dset(
                targetArgs,
                argPath,
                typeof value === 'string' ? stringInterpolator.parse(value, resolverData) : value,
              );
            }
            const options: any = {
              selectionSet: baseOptions.selectionSet,
              valuesFromResults: baseOptions.valuesFromResults,
              root,
              context,
              info,
              argsFromKeys: (keys: string[]) => {
                const args: any = {};
                dset(args, additionalResolver.keysArg, keys);
                Object.assign(args, targetArgs);
                return args;
              },
              key: lodashGet(root, additionalResolver.keyField),
            };
            return context[additionalResolver.sourceName][additionalResolver.sourceTypeName][
              additionalResolver.sourceFieldName
            ](options);
          },
        },
      },
    };
  } else if ('targetTypeName' in additionalResolver) {
    return {
      [additionalResolver.targetTypeName]: {
        [additionalResolver.targetFieldName]: {
          selectionSet: additionalResolver.requiredSelectionSet,
          resolve: (root: any, args: any, context: any, info: GraphQLResolveInfo) => {
            // Assert source exists
            if (!context[additionalResolver.sourceName]) {
              throw new Error(`No source found named "${additionalResolver.sourceName}"`);
            }
            if (!context[additionalResolver.sourceName][additionalResolver.sourceTypeName]) {
              throw new Error(
                `No root type found named "${additionalResolver.sourceTypeName}" exists in the source ${additionalResolver.sourceName}\n` +
                  `It should be one of the following; ${Object.keys(
                    context[additionalResolver.sourceName],
                  ).join(',')})}}`,
              );
            }
            if (additionalResolver.sourceFieldName === '__typename') {
              return additionalResolver.sourceTypeName;
            }
            if (
              !context[additionalResolver.sourceName][additionalResolver.sourceTypeName][
                additionalResolver.sourceFieldName
              ]
            ) {
              throw new Error(
                `No field named "${additionalResolver.sourceFieldName}" exists in the type ${additionalResolver.sourceTypeName} from the source ${additionalResolver.sourceName}`,
              );
            }

            if (!baseOptions.selectionSet) {
              baseOptions.selectionSet = generateSelectionSetFactory(
                info.schema,
                additionalResolver,
              );
            }
            const resolverData = { root, args, context, info, env: process.env };
            const targetArgs: any = {};

            deeplySetArgs(
              resolverData,
              { targetArgs },
              'targetArgs',
              additionalResolver.sourceArgs,
            );

            const options: any = {
              ...baseOptions,
              root,
              args: targetArgs,
              context,
              info,
            };
            return context[additionalResolver.sourceName][additionalResolver.sourceTypeName][
              additionalResolver.sourceFieldName
            ](options);
          },
        },
      },
    };
  } else {
    return additionalResolver;
  }
}

export function resolveAdditionalResolvers(
  baseDir: string,
  additionalResolvers: (
    | string
    | YamlConfig.AdditionalStitchingResolverObject
    | YamlConfig.AdditionalSubscriptionObject
    | YamlConfig.AdditionalStitchingBatchResolverObject
  )[],
  importFn: ImportFn,
  pubsub: PubSub,
): Promise<IResolvers[]> {
  return Promise.all(
    (additionalResolvers || []).map(async additionalResolver => {
      if (typeof additionalResolver === 'string') {
        const resolvers = await loadFromModuleExportExpression<any>(additionalResolver, {
          cwd: baseDir,
          defaultExportName: 'resolvers',
          importFn,
        });

        if (!resolvers) {
          console.warn(`Unable to load resolvers from file: ${additionalResolver}`);

          return {};
        }

        return resolvers;
      } else {
        return resolveAdditionalResolversWithoutImport(additionalResolver, pubsub);
      }
    }),
  );
}

function deeplySetArgs(resolverData: any, args: object, path: string, value: any) {
  if (typeof value === 'string') {
    dset(args, path, stringInterpolator.parse(value.toString(), resolverData));
  } else {
    for (const key in value) {
      deeplySetArgs(resolverData, args, `${path}.${key}`, value[key]);
    }
  }
}
