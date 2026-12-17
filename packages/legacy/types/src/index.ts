import type { DocumentNode, GraphQLResolveInfo, GraphQLSchema, SelectionSetNode } from 'graphql';
import type { PromiseOrValue } from 'graphql/jsutils/PromiseOrValue.js';
import type { Plugin } from '@envelop/core';
import type { Logger } from '@graphql-hive/logger';
import type { PubSub } from '@graphql-hive/pubsub';
import type { BatchDelegateOptions } from '@graphql-tools/batch-delegate';
import type {
  CreateProxyingResolverFn,
  IDelegateToSchemaOptions,
  MergedTypeConfig,
  SubschemaConfig,
  Transform,
} from '@graphql-tools/delegate';
import type { ExecutionRequest, Executor, IResolvers } from '@graphql-tools/utils';
import type { TypedDocumentNode } from '@graphql-typed-document-node/core';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import * as YamlConfig from './config.js';
import type { IMeshStore } from './store.js';

export { jsonSchema } from './config-schema.js';

export { YamlConfig };

export type MeshSource = {
  schema: GraphQLSchema;
  executor?: Executor;
  contextVariables?: Record<string, string>;
  batch?: boolean;
  merge?: Record<string, MergedTypeConfig>;
};

export interface KeyValueCacheSetOptions {
  /**
   * Specified in **seconds**, the time-to-live (TTL) value limits the lifespan
   * of the data being stored in the cache.
   */
  ttl?: number | null;
}
export interface KeyValueCache<V = any> {
  get(key: string): MaybePromise<V | undefined>;
  set(key: string, value: V, options?: KeyValueCacheSetOptions): MaybePromise<void>;
  delete(key: string): MaybePromise<boolean>;
  getKeysByPrefix(prefix: string): MaybePromise<string[]>;
}

/**
 * Optional Redis-style set operations for high-fanout indexes (for example `@cacheTag`
 * forward membership). Backends that do not implement this interface keep using
 * per-key writes plus {@link KeyValueCache.getKeysByPrefix}.
 */
export interface KeyValueCacheSets {
  addSetMembers(
    key: string,
    members: Iterable<string>,
    options?: KeyValueCacheSetOptions,
  ): MaybePromise<void>;
  getSetMembers(key: string): MaybePromise<string[]>;
  removeSetMembers(key: string, members: Iterable<string>): MaybePromise<void>;
}

export function isKeyValueCacheSets(
  cache: KeyValueCache,
): cache is KeyValueCache & KeyValueCacheSets {
  const candidate = cache as KeyValueCache & Partial<KeyValueCacheSets>;
  return (
    typeof candidate.addSetMembers === 'function' &&
    typeof candidate.getSetMembers === 'function' &&
    typeof candidate.removeSetMembers === 'function'
  );
}

/**
 * Options for {@link KeyValueCacheSlidingWindow.consumeSlidingWindow}.
 * `windowMs` must be a positive integer (whole milliseconds).
 */
export interface KeyValueCacheSlidingWindowConsumeOptions {
  key: string;
  windowMs: number;
  max: number;
  /** How many hits this call costs (default 1). */
  cost?: number;
  /** When true, do not record this call (inspection only). */
  readOnly?: boolean;
  /** When true, rejected calls are not recorded. */
  uncountRejected?: boolean;
  /** Defaults to `Date.now()`. */
  timestamp?: number;
}

/**
 * Optional atomic sliding-window admit (Redis Lua). Caches without this method
 * keep using get/set timestamp arrays in the rate-limit plugin.
 */
export interface KeyValueCacheSlidingWindow {
  consumeSlidingWindow(options: KeyValueCacheSlidingWindowConsumeOptions): MaybePromise<boolean>;
}

export function isKeyValueCacheSlidingWindow(
  cache: KeyValueCache,
): cache is KeyValueCache & KeyValueCacheSlidingWindow {
  return (
    typeof (cache as KeyValueCache & Partial<KeyValueCacheSlidingWindow>).consumeSlidingWindow ===
    'function'
  );
}

export type MeshHandlerOptions<THandlerConfig> = {
  name: string;
  config: THandlerConfig;
  baseDir: string;
  cache: KeyValueCache;
  pubsub: PubSub;
  store: IMeshStore;
  log: Logger;
  importFn: ImportFn;
};

export type GetMeshSourcePayload = {
  fetchFn: MeshFetch;
};

// Handlers
export interface MeshHandler {
  getMeshSource: (payload: GetMeshSourcePayload) => Promise<MeshSource>;
}

export interface MeshHandlerLibrary<TConfig = any> {
  new (options: MeshHandlerOptions<TConfig>): MeshHandler;
}

export interface MeshTransformOptions<Config = any> {
  apiName: string;
  config: Config;
  baseDir: string;
  cache: KeyValueCache;
  pubsub: PubSub;
  importFn: ImportFn;
  log: Logger;
}

export interface MeshTransformLibrary<Config = any> {
  new (options: MeshTransformOptions<Config>): MeshTransform;
}

export interface MeshTransform<T = any> extends Transform<T> {
  noWrap?: boolean;
}

export type Maybe<T> = null | undefined | T;

export interface MeshMergerOptions {
  cache: KeyValueCache;
  pubsub: PubSub;
  log: Logger;
  store: IMeshStore;
}

export interface MeshMergerLibrary {
  new (options: MeshMergerOptions): MeshMerger;
}

export interface MeshMergerContext {
  rawSources: RawSourceOutput[];
  typeDefs?: DocumentNode[];
  resolvers?: IResolvers | IResolvers[];
}

export interface MeshMerger {
  name: string;
  getUnifiedSchema(mergerContext: MeshMergerContext): SubschemaConfig | Promise<SubschemaConfig>;
}

export type MeshPluginOptions<TConfig> = TConfig & {
  cache: KeyValueCache;
  /**
   * Init-time PubSub from Mesh plugin factory / Hive Gateway `ctx`.
   * Prefer GraphQL `context.pubsub` at request time when available.
   */
  pubsub?: PubSub;
  baseDir: string;
  importFn: ImportFn;
  /** Optional Mesh/Hive logger for plugins that need init-time diagnostics (e.g. New Relic agent missing). Prefer Yoga/Gateway `context.log` at request time. */
  log?: Logger;
};

export type MeshPluginFactory<TConfig> = (options: MeshPluginOptions<TConfig>) => Plugin;

export type OnDelegateHookPayload<TContext> = Partial<BatchDelegateOptions<TContext>> &
  Partial<IDelegateToSchemaOptions<TContext>> & {
    sourceName: string;
    typeName: string;
    fieldName: string;
  };

export type OnDelegateHook<TContext> = (
  payload: OnDelegateHookPayload<TContext>,
) => PromiseOrValue<OnDelegateHookDone | void>;

export type OnDelegateHookDonePayload = {
  result: any;
  setResult: (result: any) => void;
};

export type OnDelegateHookDone = (payload: OnDelegateHookDonePayload) => PromiseOrValue<void>;

export type MeshPlugin<TContext> = Plugin<TContext> & {
  onFetch?: OnFetchHook<TContext>;
  onDelegate?: OnDelegateHook<TContext>;
  [Symbol.asyncDispose]?: () => PromiseLike<void> | void;
};

export type MeshFetch = (
  url: string,
  options?: MeshFetchRequestInit,
  context?: any,
  info?: GraphQLResolveInfo,
) => MaybePromise<Response>;

export type MeshFetchRequestInit = Omit<RequestInit, 'headers'> & {
  headers?: Record<string, string>;
};

export interface OnFetchHookPayload<TContext> {
  url: string;
  setURL(url: URL | string): void;
  options: MeshFetchRequestInit;
  setOptions(options: MeshFetchRequestInit): void;
  context: TContext;
  info: GraphQLResolveInfo;
  fetchFn: MeshFetch;
  setFetchFn: (fetchFn: MeshFetch) => void;
  executionRequest?: Omit<ExecutionRequest, 'info'> & { info?: GraphQLResolveInfo };
  log: Logger;
  requestId?: string;
  endResponse: (response$: MaybePromise<Response>) => void;
}

export interface OnFetchHookDonePayload {
  response: Response;
  setResponse: (response: Response) => void;
}

export type OnFetchHookDone = (payload: OnFetchHookDonePayload) => MaybePromise<void>;

export type OnFetchHook<TContext> = (
  payload: OnFetchHookPayload<TContext>,
) => MaybePromise<void | OnFetchHookDone>;

export type RawSourceOutput = {
  name: string;
  schema: GraphQLSchema;
  executor?: Executor;
  transforms: MeshTransform[];
  contextVariables: Record<string, string>;
  handler: MeshHandler;
  batch: boolean;
  merge?: Record<string, MergedTypeConfig>;
  createProxyingResolver: CreateProxyingResolverFn<any>;
};

export type GraphQLOperation<TData, TVariables> = TypedDocumentNode<TData, TVariables> | string;

export type ImportFn = <T = any>(moduleId: string, noCache?: boolean) => Promise<T>;

export type SelectionSetParam = SelectionSetNode | DocumentNode | string | SelectionSetNode;
export type SelectionSetParamOrFactory =
  ((subtree: SelectionSetNode) => SelectionSetParam) | SelectionSetParam;

export type InContextSdkMethodBatchingParams<TDefaultReturn, TArgs, TKey, TReturn> = {
  key: TKey;
  argsFromKeys: (keys: TKey[]) => TArgs;
  valuesFromResults?: (results: TDefaultReturn, keys: TKey[]) => TReturn | TReturn[];
};

export type InContextSdkMethodRegularParams<TDefaultReturn, TArgs, TReturn> = {
  args?: TArgs;
  valuesFromResults?: (results: TDefaultReturn) => TReturn | TReturn[];
};

export type InContextSdkMethodCustomSelectionSetParams = {
  // Use this parameter if the selection set of the return type doesn't match
  selectionSet: SelectionSetParamOrFactory;
  info?: GraphQLResolveInfo;
};

export type InContextSdkMethodInfoParams = {
  info: GraphQLResolveInfo;
};

export type InContextSdkMethodAutoSelectionSetParams = {
  // Use this parameter if the selection set of the return type doesn't match
  autoSelectionSetWithDepth: number;
  info?: GraphQLResolveInfo;
};

export type InContextSdkMethodParams<TDefaultReturn, TArgs, TContext, TKey, TReturn> = {
  root?: any;
  context: TContext;
} & (
  | InContextSdkMethodCustomSelectionSetParams
  | InContextSdkMethodInfoParams
  | InContextSdkMethodAutoSelectionSetParams
) &
  (
    | InContextSdkMethodBatchingParams<TDefaultReturn, TArgs, TKey, TReturn>
    | InContextSdkMethodRegularParams<TDefaultReturn, TArgs, TReturn>
  );

export type InContextSdkMethod<TDefaultReturn = any, TArgs = any, TContext = any> = <
  TKey,
  TReturn = TDefaultReturn,
>(
  params: InContextSdkMethodParams<TDefaultReturn, TArgs, TContext, TKey, TReturn>,
) => Promise<TReturn>;
