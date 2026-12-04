import {
  getOperationAST,
  GraphQLError,
  isObjectType,
  Kind,
  specifiedRules,
  validate,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLObjectType,
  type GraphQLSchema,
  type NameNode,
  type OperationTypeNode,
  type SelectionSetNode,
} from 'graphql';
import type { Plugin } from '@envelop/core';
import { envelop, useEngine, useExtendContext, useSchema } from '@envelop/core';
import { Logger } from '@graphql-hive/logger';
import { MemPubSub, type PubSub } from '@graphql-hive/pubsub';
import { process } from '@graphql-mesh/cross-helpers';
import type {
  GraphQLOperation,
  KeyValueCache,
  MeshFetch,
  MeshPlugin,
  MeshTransform,
  OnDelegateHook,
  OnFetchHook,
  OnFetchHookPayload,
  RawSourceOutput,
} from '@graphql-mesh/types';
import {
  applySchemaTransforms,
  ensureResolveToDirectiveDefinition,
  getHeadersObj,
  getInContextSDK,
  groupTransforms,
  isDisposable,
  parseWithCache,
  wrapFetchWithHooks,
} from '@graphql-mesh/utils';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import type { CreateProxyingResolverFn, SubschemaConfig } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import type { ExecutionResult, Executor } from '@graphql-tools/utils';
import {
  asArray,
  getDirectiveExtensions,
  getRootTypeMap,
  isAsyncIterable,
  memoize1,
} from '@graphql-tools/utils';
import { wrapSchema } from '@graphql-tools/wrap';
import { AsyncDisposableStack, DisposableSymbols } from '@whatwg-node/disposablestack';
import { fetch as defaultFetchFn } from '@whatwg-node/fetch';
import {
  handleMaybePromise,
  mapAsyncIterator,
  type MaybePromise,
} from '@whatwg-node/promise-helpers';
import { MESH_CONTEXT_SYMBOL } from './constants.js';
import type { ExecuteMeshFn, GetMeshOptions, MeshExecutor, SubscribeMeshFn } from './types.js';
import { getOriginalError } from './utils.js';

type SdkRequester = (document: DocumentNode, variables?: any, operationContext?: any) => any;

export interface MeshInstance extends AsyncDisposable {
  execute: ExecuteMeshFn;
  subscribe: SubscribeMeshFn;
  schema: GraphQLSchema;
  /**
   * Servable Supergraph SDL when the composed (or artifact) supergraph matches
   * the live executable schema. Undefined when there is no supergraph or when
   * root transforms, additionalTypeDefs, or additionalResolvers augmented the
   * schema after composition (in which case HTTP serves `schema` via Yoga).
   */
  supergraphSdl?: string;
  createExecutor(globalContext: any): MeshExecutor;
  rawSources: RawSourceOutput[];
  destroy(): MaybePromise<void>;
  /**
   * Register cleanup to run when {@link destroy} / `await using` disposes this mesh.
   */
  deferDispose(fn: () => MaybePromise<void>): void;
  pubsub: PubSub;
  cache: KeyValueCache;
  log: Logger;
  plugins: Plugin[];
  getEnveloped: ReturnType<typeof envelop>;
  sdkRequesterFactory(globalContext: any): SdkRequester;
}

const memoizedGetEnvelopedFactory = memoize1(function getEnvelopedFactory(
  plugins: MeshPlugin<any>[],
) {
  return envelop({
    plugins,
  });
});

export function wrapFetchWithPlugins<TContext = any>(plugins: MeshPlugin<TContext>[]): MeshFetch {
  const onFetchHooks: OnFetchHook<TContext>[] = [];
  for (const plugin of plugins) {
    if (plugin?.onFetch != null) {
      onFetchHooks.push(plugin.onFetch);
    }
  }
  return wrapFetchWithHooks(onFetchHooks);
}

// Use in-context-sdk for tracing
function createProxyingResolverFactory(
  apiName: string,
  rootTypeMap: Map<OperationTypeNode, GraphQLObjectType>,
): CreateProxyingResolverFn {
  return function createProxyingResolver({ operation }) {
    const rootType = rootTypeMap.get(operation);
    return function proxyingResolver(root, args, context, info) {
      if (!context?.[apiName]?.[rootType.name]?.[info.fieldName]) {
        throw new Error(
          `${info.fieldName} couldn't find in ${rootType.name} of ${apiName} as a ${operation}`,
        );
      }
      return context[apiName][rootType.name][info.fieldName]({ root, args, context, info });
    };
  };
}

export async function getMesh(options: GetMeshOptions): Promise<MeshInstance> {
  const rawSources: RawSourceOutput[] = [];
  const {
    pubsub = new MemPubSub(),
    cache,
    log = new Logger({ prefix: '' }),
    additionalEnvelopPlugins = [],
    sources,
    merger,
    additionalResolvers = [],
    additionalTypeDefs = [],
    transforms = [],
    fetchFn = defaultFetchFn,
    disposables: providedDisposables,
  } = options;
  const ownsDisposables = providedDisposables == null;
  const disposables = providedDisposables ?? new AsyncDisposableStack();

  try {
    if (isDisposable(cache)) {
      disposables.use(cache as Disposable | AsyncDisposable);
    }
    if (isDisposable(pubsub)) {
      disposables.use(pubsub as Disposable | AsyncDisposable);
    }

    const getMeshLogger = log.child('GetMesh');
    getMeshLogger.debug(`Getting subschemas from source handlers`);
    let failed = false;
    const initialPluginList: MeshPlugin<any>[] = [
      // TODO: Not a good practise to expect users to be a Yoga user
      useExtendContext(
        ({
          request,
          req,
          connectionParams,
        }: {
          request: Request;
          req?: { headers?: Record<string, string> };
          connectionParams?: Record<string, string>;
        }) => {
          // Maybe Node-like environment
          if (req?.headers) {
            return {
              headers: getHeadersObj(req.headers),
              connectionParams,
            };
          }
          // Fetch environment
          if (request?.headers) {
            return {
              headers: getHeadersObj(request.headers),
              connectionParams,
            };
          }
          return {};
        },
      ),
      useExtendContext(() => ({
        pubsub,
        cache,
        log,
        fetch: wrappedFetchFn,
        [MESH_CONTEXT_SYMBOL]: true,
      })),
      {
        onFetch({ setFetchFn }: OnFetchHookPayload<any>) {
          setFetchFn(fetchFn);
        },
      },
      ...additionalEnvelopPlugins,
    ];
    const wrappedFetchFn: MeshFetch = wrapFetchWithPlugins(initialPluginList);
    await Promise.allSettled(
      sources.map(async (apiSource, index) => {
        const apiName = apiSource.name;
        const sourceLogger = log.child({ source: apiName });
        sourceLogger.debug(`Generating the schema`);
        try {
          const source = await apiSource.handler.getMeshSource({
            fetchFn: wrappedFetchFn,
          });
          if (isDisposable(apiSource.handler)) {
            disposables.use(apiSource.handler as Disposable | AsyncDisposable);
          }
          sourceLogger.debug(`The schema has been generated successfully`);

          let apiSchema = source.schema;

          sourceLogger.debug(`Analyzing transforms`);

          let transforms: MeshTransform[];

          const { wrapTransforms, noWrapTransforms } = groupTransforms(apiSource.transforms);

          if (!wrapTransforms?.length && noWrapTransforms?.length) {
            sourceLogger.debug(`${noWrapTransforms.length} bare transforms found and applying`);
            apiSchema = applySchemaTransforms(
              apiSchema,
              source as SubschemaConfig,
              null,
              noWrapTransforms,
            );
          } else {
            transforms = apiSource.transforms;
          }

          for (const transform of apiSource.transforms || []) {
            if (isDisposable(transform)) {
              disposables.use(transform as Disposable | AsyncDisposable);
            }
          }

          const rootTypeMap = getRootTypeMap(apiSchema);
          rawSources[index] = {
            name: apiName,
            schema: apiSchema,
            executor: source.executor,
            transforms,
            contextVariables: source.contextVariables || {},
            handler: apiSource.handler,
            batch: 'batch' in source ? source.batch : true,
            merge: source.merge,
            createProxyingResolver: createProxyingResolverFactory(apiName, rootTypeMap),
          };
        } catch (e: any) {
          sourceLogger.debug(e);
          sourceLogger.error(`Failed to generate the schema for the source\n ${e.message}`);
          failed = true;
        }
      }),
    );

    if (failed) {
      throw new Error(
        `Schemas couldn't be generated successfully. Check for the logs by running Mesh${
          process.env.DEBUG == null
            ? ' with DEBUG=1 environmental variable to get more verbose output'
            : ''
        }.`,
      );
    }

    getMeshLogger.debug(`Schemas have been generated by the source handlers`);

    getMeshLogger.debug(`Merging schemas using the defined merging strategy.`);
    const normalizedAdditionalTypeDefs = ensureResolveToDirectiveDefinition(additionalTypeDefs);
    const unifiedSubschema = await merger.getUnifiedSchema({
      rawSources,
      typeDefs: normalizedAdditionalTypeDefs,
      resolvers: additionalResolvers,
    });

    unifiedSubschema.transforms = unifiedSubschema.transforms || [];

    // Bare (`noWrap`) transforms rewrite the schema only. The backbone executor was built from
    // the schema before them, so remember how the root Subscription type and fields were renamed.
    const backboneSubscriptionTypeName = unifiedSubschema.schema.getSubscriptionType()?.name;
    let subscriptionFieldBackboneNames = new Map<string, string>();

    for (const rootLevelTransform of transforms) {
      if (isDisposable(rootLevelTransform)) {
        disposables.use(rootLevelTransform as Disposable | AsyncDisposable);
      }
      if (rootLevelTransform.noWrap) {
        if (rootLevelTransform.transformSchema) {
          const schemaBeforeTransform = unifiedSubschema.schema;
          unifiedSubschema.schema = rootLevelTransform.transformSchema(
            unifiedSubschema.schema,
            unifiedSubschema,
          );
          subscriptionFieldBackboneNames = trackSubscriptionFieldRenames(
            subscriptionFieldBackboneNames,
            schemaBeforeTransform,
            unifiedSubschema.schema,
          );
        }
      } else {
        unifiedSubschema.transforms.push(rootLevelTransform);
      }
    }

    const currentSubscriptionTypeName = unifiedSubschema.schema.getSubscriptionType()?.name;
    const subscriptionTypeRename =
      backboneSubscriptionTypeName &&
      currentSubscriptionTypeName &&
      backboneSubscriptionTypeName !== currentSubscriptionTypeName
        ? { from: currentSubscriptionTypeName, to: backboneSubscriptionTypeName }
        : undefined;

    let inContextSDK: Record<string, any>;

    let schema: GraphQLSchema = unifiedSubschema.schema;

    // `wrapSchema` proxies every root field, including `@resolveTo(pubsubTopic)` subscriptions, so
    // the backbone route cannot be picked from the wrapped fields. Route inside the wrapped
    // subschema instead: the wrapper applies its transforms around this executor, which keeps
    // working in the unified schema's own field names (e.g. after a root rename).
    const unifiedBackboneExecutor = (
      unifiedSubschema.schema.extensions as { backboneExecutor?: Executor } | undefined
    )?.backboneExecutor;
    if (
      unifiedBackboneExecutor &&
      unifiedSubschema.executor == null &&
      unifiedSubschema.transforms?.length
    ) {
      const unifiedSchemaForExecution = unifiedSubschema.schema;
      const defaultUnifiedExecutor = createDefaultExecutor(unifiedSchemaForExecution);
      unifiedSubschema.executor = request =>
        isBackboneResolveToSubscription(
          unifiedSchemaForExecution,
          request.document,
          request.operationName,
        )
          ? unifiedBackboneExecutor({
              ...request,
              document: translateSubscriptionFieldNames(
                request.document,
                request.operationName,
                subscriptionFieldBackboneNames,
                subscriptionTypeRename,
              ),
            })
          : defaultUnifiedExecutor(request);
    }

    if (unifiedSubschema.executor != null || unifiedSubschema.transforms?.length) {
      schema = wrapSchema(unifiedSubschema);
    }

    // Root transforms, additionalTypeDefs, and additionalResolvers change the live
    // executable schema after composition. Keep `schema.extensions.supergraphSdl`
    // for compile-time artifacts, but do not expose it as servable `mesh.supergraphSdl`
    // so HTTP serves the live executable schema through Yoga instead of stale SDL.
    const hasPostComposeAugmentations =
      transforms.length > 0 ||
      asArray(additionalTypeDefs).length > 0 ||
      asArray(additionalResolvers).length > 0;
    const rawSupergraphSdl = (schema.extensions as { supergraphSdl?: string } | undefined)
      ?.supergraphSdl;
    const supergraphSdl =
      !hasPostComposeAugmentations &&
      typeof rawSupergraphSdl === 'string' &&
      rawSupergraphSdl.length > 0
        ? rawSupergraphSdl
        : undefined;

    // `additionalTypeDefs` may add fields with `@connect` after source handlers already
    // ran `processDirectives` and wrapSchema installed rename proxies. Re-process so
    // *new* fields get HTTP resolvers; do not replace proxies on already-wired fields
    // (those translate renamed `$args` back to source names).
    // Optional dynamic import: runtime must not depend on transport-connect; openapi /
    // json-schema / odata handlers already pull it in when Connect is used.
    if (additionalTypeDefs?.length) {
      try {
        // eslint-disable-next-line import/no-extraneous-dependencies -- optional peer; see comment above
        const { processDirectives } = await import('@graphql-mesh/transport-connect');
        schema = processDirectives(schema, {
          globalFetch: wrappedFetchFn,
          pubsub,
          log: getMeshLogger,
          preserveExistingFieldResolvers: true,
        });
      } catch (err: any) {
        const code = err?.code;
        if (code !== 'ERR_MODULE_NOT_FOUND' && code !== 'MODULE_NOT_FOUND') {
          throw err;
        }
        getMeshLogger.debug(
          `Skipping @connect reprocess after additionalTypeDefs (transport-connect not installed)`,
        );
      }
    }

    const backboneExecutor = (schema.extensions as { backboneExecutor?: Executor } | undefined)
      ?.backboneExecutor;
    const subscribeEngine = ((args: Parameters<typeof normalizedExecutor>[0]) => {
      if (
        backboneExecutor &&
        isBackboneResolveToSubscription(args.schema, args.document, args.operationName)
      ) {
        return backboneExecutor({
          document: translateSubscriptionFieldNames(
            args.document,
            args.operationName,
            subscriptionFieldBackboneNames,
            subscriptionTypeRename,
          ),
          variables: args.variableValues as Record<string, any> | undefined,
          context: args.contextValue,
          rootValue: args.rootValue,
          operationName: args.operationName ?? undefined,
        });
      }
      return normalizedExecutor(args);
    }) as typeof normalizedExecutor;

    const plugins = [
      useEngine({
        execute: normalizedExecutor,
        subscribe: subscribeEngine,
        validate,
        parse: parseWithCache,
        specifiedRules,
      }),
      useSchema(schema),
      useExtendContext(() => {
        if (!inContextSDK) {
          const onDelegateHooks: OnDelegateHook<any>[] = [];
          for (const plugin of initialPluginList) {
            if (plugin?.onDelegate != null) {
              onDelegateHooks.push(plugin.onDelegate);
            }
          }
          inContextSDK = getInContextSDK(schema, rawSources, log, onDelegateHooks);
        }
        return inContextSDK;
      }),
      {
        onExecute() {
          return {
            onExecuteDone({ result, setResult }) {
              if (result.errors) {
                // Print errors with stack trace in development
                if (process.env.NODE_ENV === 'production') {
                  for (const error of result.errors) {
                    const origError = getOriginalError(error);
                    if (origError) {
                      log.error(origError.stack || origError.message);
                    }
                  }
                } else {
                  setResult({
                    ...result,
                    errors: result.errors.map(error => {
                      const origError = getOriginalError(error);
                      if (origError) {
                        return new GraphQLError(error.message, {
                          ...error,
                          extensions: {
                            ...error.extensions,
                            originalError: {
                              name: origError.name,
                              message: origError.message,
                              stack: origError.stack,
                            },
                          },
                        });
                      }
                      return error;
                    }),
                  });
                }
              }
            },
          };
        },
      },
      ...initialPluginList,
    ];

    function createExecutor(globalContext?: any): MeshExecutor {
      const getEnveloped = memoizedGetEnvelopedFactory(plugins);
      return function meshExecutor<TVariables = any, TContext = any, TRootValue = any, TData = any>(
        documentOrSDL: GraphQLOperation<TData, TVariables>,
        variableValues?: TVariables,
        contextValue?: TContext,
        rootValue?: TRootValue,
        operationName?: string,
      ) {
        const globalContextClone = globalContext ? Object.create(globalContext) : undefined;
        const { schema, parse, execute, subscribe, contextFactory } =
          getEnveloped(globalContextClone);
        const document = typeof documentOrSDL === 'string' ? parse(documentOrSDL) : documentOrSDL;
        const operationAST = getOperationAST(document, operationName);
        if (!operationAST) {
          throw new Error(`Cannot execute a request without a valid operation.`);
        }
        const isSubscription = operationAST.operation === 'subscription';
        const executeFn = isSubscription ? subscribe : execute;
        return handleMaybePromise(
          () => contextFactory(contextValue),
          contextValue =>
            executeFn({
              schema,
              document,
              contextValue,
              rootValue,
              variableValues,
              operationName,
            }),
        );
      };
    }

    function sdkRequesterFactory(globalContext: any): SdkRequester {
      const executor = createExecutor(globalContext);
      return function sdkRequester(...args) {
        return handleMaybePromise(
          () => executor(...args),
          function handleExecutorResultForSdk(result) {
            if (isAsyncIterable(result)) {
              return mapAsyncIterator(result, extractDataOrThrowErrors);
            }
            return extractDataOrThrowErrors(result);
          },
        );
      };
    }

    for (const plugin of plugins) {
      if (isDisposable(plugin)) {
        disposables.use(plugin as Disposable | AsyncDisposable);
      }
    }

    function meshDestroy(): MaybePromise<void> {
      return disposables.disposeAsync();
    }

    return {
      schema,
      supergraphSdl,
      rawSources,
      cache,
      pubsub,
      destroy: meshDestroy,
      deferDispose(fn: () => MaybePromise<void>) {
        disposables.defer(fn);
      },
      log,
      plugins,
      get getEnveloped() {
        return memoizedGetEnvelopedFactory(plugins);
      },
      createExecutor,
      get execute() {
        return createExecutor();
      },
      get subscribe() {
        return createExecutor();
      },
      sdkRequesterFactory,
      async [DisposableSymbols.asyncDispose]() {
        await meshDestroy();
      },
    };
  } catch (error) {
    if (ownsDisposables) {
      try {
        await disposables.disposeAsync();
      } catch {
        // Keep the original initialization error.
      }
    }
    throw error;
  }
}

/**
 * Records, for each root Subscription field of `after`, the name it had in the schema the
 * backbone executor was built from. Equal-length transforms map positionally (covering both
 * renames and name swaps); transforms that only drop fields keep the surviving names.
 */
function trackSubscriptionFieldRenames(
  previous: Map<string, string>,
  before: GraphQLSchema,
  after: GraphQLSchema,
): Map<string, string> {
  const beforeNames = Object.keys(
    (before.getSubscriptionType()?.getFields() ?? {}) as Record<string, unknown>,
  );
  const afterNames = Object.keys(
    (after.getSubscriptionType()?.getFields() ?? {}) as Record<string, unknown>,
  );
  const beforeNameSet = new Set(beforeNames);
  const droppedFieldsOnly =
    afterNames.length < beforeNames.length && afterNames.every(name => beforeNameSet.has(name));
  const next = new Map<string, string>();
  afterNames.forEach((name, index) => {
    let nameBeforeTransform: string | undefined;
    if (afterNames.length === beforeNames.length) {
      nameBeforeTransform = beforeNames[index];
    } else if (droppedFieldsOnly) {
      nameBeforeTransform = name;
    }
    if (nameBeforeTransform == null) {
      return;
    }
    const backboneName = previous.get(nameBeforeTransform) ?? nameBeforeTransform;
    if (backboneName !== name) {
      next.set(name, backboneName);
    }
  });
  return next;
}

/**
 * Rewrites root Subscription fields and root Subscription fragment type conditions of the
 * operation from the names of the (renamed) schema back to the names the backbone executor
 * knows. Field response keys stay the same through an alias.
 */
function translateSubscriptionFieldNames(
  document: DocumentNode,
  operationName: string | null | undefined,
  backboneNames: Map<string, string>,
  subscriptionTypeRename?: { from: string; to: string },
): DocumentNode {
  if (backboneNames.size === 0 && !subscriptionTypeRename) {
    return document;
  }
  const operation = getOperationAST(document, operationName);
  if (!operation || operation.operation !== 'subscription') {
    return document;
  }
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(definition.name.value, definition);
    }
  }
  const rewrittenFragments = new Map<string, FragmentDefinitionNode>();
  const rewriteSelectionSet = (selectionSet: SelectionSetNode): SelectionSetNode => ({
    ...selectionSet,
    selections: selectionSet.selections.map(selection => {
      if (selection.kind === Kind.FIELD) {
        const backboneName = backboneNames.get(selection.name.value);
        if (backboneName == null) {
          return selection;
        }
        return {
          ...selection,
          alias: selection.alias ?? { kind: Kind.NAME, value: selection.name.value },
          name: { kind: Kind.NAME, value: backboneName },
        };
      }
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        const typeCondition =
          selection.typeCondition &&
          subscriptionTypeRename &&
          selection.typeCondition.name.value === subscriptionTypeRename.from
            ? {
                ...selection.typeCondition,
                name: { kind: Kind.NAME, value: subscriptionTypeRename.to } as NameNode,
              }
            : selection.typeCondition;
        return {
          ...selection,
          typeCondition,
          selectionSet: rewriteSelectionSet(selection.selectionSet),
        };
      }
      const fragment = fragments.get(selection.name.value);
      if (fragment && !rewrittenFragments.has(fragment.name.value)) {
        // Placeholder first so a fragment cycle cannot recurse forever.
        rewrittenFragments.set(fragment.name.value, fragment);
        const typeCondition =
          subscriptionTypeRename &&
          fragment.typeCondition.name.value === subscriptionTypeRename.from
            ? {
                ...fragment.typeCondition,
                name: { kind: Kind.NAME, value: subscriptionTypeRename.to } as NameNode,
              }
            : fragment.typeCondition;
        rewrittenFragments.set(fragment.name.value, {
          ...fragment,
          typeCondition,
          selectionSet: rewriteSelectionSet(fragment.selectionSet),
        });
      }
      return selection;
    }),
  });
  const rewrittenOperation = {
    ...operation,
    selectionSet: rewriteSelectionSet(operation.selectionSet),
  };
  return {
    ...document,
    definitions: document.definitions.map(definition => {
      if (definition === operation) {
        return rewrittenOperation;
      }
      if (definition.kind === Kind.FRAGMENT_DEFINITION) {
        return rewrittenFragments.get(definition.name.value) ?? definition;
      }
      return definition;
    }),
  };
}

function isBackboneResolveToSubscription(
  schema: GraphQLSchema,
  document: DocumentNode,
  operationName?: string | null,
): boolean {
  const operation = getOperationAST(document, operationName);
  if (!operation || operation.operation !== 'subscription') {
    return false;
  }
  const subscriptionType = schema.getSubscriptionType();
  if (!subscriptionType || !isObjectType(subscriptionType)) {
    return false;
  }
  const fragments = new Map<string, FragmentDefinitionNode>();
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.set(def.name.value, def);
    }
  }
  const fields = subscriptionType.getFields();
  const visitedFragments = new Set<string>();
  const hasResolveToRoot = (selectionSet: SelectionSetNode): boolean => {
    for (const sel of selectionSet.selections) {
      if (sel.kind === Kind.FIELD) {
        const field = fields[sel.name.value];
        if (!field || typeof field.subscribe === 'function') {
          continue;
        }
        const dirs = getDirectiveExtensions<{ resolveTo: { pubsubTopic?: string } }>(field, schema);
        if (dirs?.resolveTo?.some(d => Boolean(d?.pubsubTopic))) {
          return true;
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        if (hasResolveToRoot(sel.selectionSet)) {
          return true;
        }
      } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
        if (visitedFragments.has(sel.name.value)) {
          continue;
        }
        visitedFragments.add(sel.name.value);
        const frag = fragments.get(sel.name.value);
        if (frag && hasResolveToRoot(frag.selectionSet)) {
          return true;
        }
      }
    }
    return false;
  };
  return hasResolveToRoot(operation.selectionSet);
}

function extractDataOrThrowErrors<T>(result: ExecutionResult<T>): T {
  if (result.errors) {
    if (result.errors.length === 1) {
      throw result.errors[0];
    }
    throw new AggregateError(result.errors);
  }
  return result.data;
}
