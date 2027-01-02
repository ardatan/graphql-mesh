import DataLoader from 'dataloader';
import {
  getNamedType,
  GraphQLList,
  print,
  type FieldNode,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';
import {
  delegateToSchema,
  getStoredKeysCacheKey,
  type SubschemaConfig,
} from '@graphql-tools/delegate';
import { memoize1, memoize3, relocatedError } from '@graphql-tools/utils';
import { fakePromise } from '@whatwg-node/promise-helpers';
import { type BatchDelegateOptions } from './types.js';

const DEFAULT_ARGS_FROM_KEYS = (keys: ReadonlyArray<any>) => ({ ids: keys });

/** The batch root field is the lookup list, not the client list that carried `@stream`. */
function fieldNodesWithoutStream(
  fieldNodes: ReadonlyArray<FieldNode> | undefined,
): FieldNode[] | undefined {
  if (fieldNodes == null) {
    return undefined;
  }
  let changed = false;
  const next = fieldNodes.map(fieldNode => {
    if (!fieldNode.directives?.some(directive => directive.name.value === 'stream')) {
      return fieldNode;
    }
    changed = true;
    const directives = fieldNode.directives.filter(directive => directive.name.value !== 'stream');
    return {
      ...fieldNode,
      directives: directives.length > 0 ? directives : undefined,
    };
  });
  return changed ? next : (fieldNodes as FieldNode[]);
}

function createBatchFn<K = any>(options: BatchDelegateOptions) {
  const argsFromKeys = options.argsFromKeys ?? DEFAULT_ARGS_FROM_KEYS;
  const fieldName = options.fieldName ?? options.info.fieldName;
  const { valuesFromResults, lazyOptionsFn } = options;

  return function batchFn(keys: ReadonlyArray<K>) {
    return fakePromise()
      .then(() => {
        const delegateOptions = lazyOptionsFn == null ? options : lazyOptionsFn(options, keys);
        // A resolver can be called with the same field selected more than once,
        // for example `{ user { id } user { name } }`. Keep every field node.
        const fieldNodes = delegateOptions.fieldNodes ?? delegateOptions.info?.fieldNodes;
        return delegateToSchema({
          returnType: new GraphQLList(
            getNamedType(delegateOptions.returnType || delegateOptions.info.returnType),
          ),
          onLocatedError: originalError => {
            if (originalError.path == null) {
              return originalError;
            }

            const [pathFieldName, pathNumber, ...rest] = originalError.path;

            if (pathFieldName !== fieldName) {
              return originalError;
            }
            const pathNumberType = typeof pathNumber;
            if (pathNumberType !== 'number') {
              return originalError;
            }

            return relocatedError(originalError, [fieldName, ...rest]);
          },
          args: argsFromKeys(keys),
          ...delegateOptions,
          fieldNodes: fieldNodesWithoutStream(fieldNodes),
          // One batch serves every caller. The first caller's path would put
          // every item error on that item; each load relocates with its own path.
          info: withoutGatewayPath(delegateOptions.info ?? options.info),
        });
      })
      .then(results => {
        const values =
          valuesFromResults == null
            ? results
            : results instanceof Error
              ? keys.map(() => results)
              : valuesFromResults(results, keys);

        if (!Array.isArray(values)) {
          return keys.map(() => values);
        }

        // DataLoader's batch function must resolve to a dense array whose
        // length matches the keys: its `isArrayLike` check requires
        // `hasOwnProperty(length - 1)`, so a sparse array (e.g. one whose
        // trailing slot was never assigned because the last key had no
        // matching row in the subschema result) makes it throw
        // "did not return a Promise of an Array". Normalise to a dense array
        // of `keys.length`, padding any missing entries with `null`.
        const dense = new Array(keys.length);
        for (let i = 0; i < keys.length; i++) {
          dense[i] = values[i] ?? null;
        }
        return dense;
      })
      .catch(error => keys.map(() => error));
  };
}

const getLoadersMap = memoize3(function getLoadersMap<K, V, C>(
  _rootValue: Record<string, any>,
  _context: Record<string, any>,
  _schema: GraphQLSchema | SubschemaConfig<any, any, any, any>,
) {
  return new Map<string, DataLoader<K, V, C>>();
});

const GLOBAL_CONTEXT = {};

// Missing context and root value would otherwise keep one loader per operation
// for as long as the schema lives. Each execution has its own operation node,
// so this map can be collected with that request. Distinct operations still
// do not share a cached entity.
const fallbackLoadersByOperation = new WeakMap<
  object,
  WeakMap<object, Map<string, DataLoader<any, any, any>>>
>();

const memoizedJsonStringify = memoize1(function jsonStringify(value: any) {
  return JSON.stringify(value);
});

const memoizedPrint = memoize1(print);

function defaultCacheKeyFn(key: any) {
  if (typeof key === 'object') {
    return memoizedJsonStringify(key);
  }
  return key;
}

export function getLoader<K = any, V = any, C = K>(
  options: BatchDelegateOptions<any>,
): DataLoader<K, V, C> {
  const {
    schema,
    context,
    info,
    fieldName = info.fieldName,
    dataLoaderOptions,
    fieldNodes = info.fieldNodes,
    returnType = info.returnType,
    argsFromKeys = DEFAULT_ARGS_FROM_KEYS,
    key,
  } = options;
  // we want to use the rootvalue because on streaming results it will be available
  // and will always change for the next value in the iterable. this makes sure
  // that the data loader does not use the same cache for each streaming value
  // but the rootvalue alone is not enough, servers like mercurius share a single
  // rootvalue across all requests so the context has to scope the loaders too
  const fallbackOperation =
    context == null && info?.rootValue == null ? info?.operation : undefined;
  const loaders =
    fallbackOperation != null
      ? fallbackLoadersFor<K, V, C>(fallbackOperation, schema)
      : getLoadersMap<K, V, C>(
          info?.rootValue || GLOBAL_CONTEXT,
          context || GLOBAL_CONTEXT,
          schema,
        );

  let cacheKey = fieldName + getStoredKeysCacheKey(info);

  // A shared context or root value can outlive one request. Keep the operation
  // in that key so a later query does not reuse an earlier query's cached entity.
  // The fallback map above is already scoped to one operation.
  if (fallbackOperation == null && info?.operation != null) {
    cacheKey += memoizedPrint(info.operation);
  }

  if (returnType) {
    const namedType = getNamedType(returnType);
    cacheKey += '@' + namedType.name;
  }

  // An explicit selectionSet replaces the field-node selections. Callers that
  // share that set can batch together even when their own selections differ.
  // Otherwise keep every field node, so a repeated field selection is not collapsed.
  if (options.selectionSet != null) {
    cacheKey += memoizedPrint(options.selectionSet);
  } else if (fieldNodes != null) {
    for (const fieldNode of fieldNodes) {
      if (fieldNode.selectionSet != null) {
        cacheKey += memoizedPrint(fieldNode.selectionSet);
      }
    }
  }

  const fieldNode = fieldNodes?.[0];
  if (fieldNode?.arguments) {
    const args = argsFromKeys([key]);
    cacheKey += fieldNode.arguments
      .filter(arg => arg.name.value in args)
      .map(arg => memoizedPrint(arg))
      .join(',');
  }

  let loader = loaders.get(cacheKey);

  if (loader === undefined) {
    const batchFn = createBatchFn(options);
    loader = new DataLoader<K, V, C>(batchFn, {
      // Prevents the keys to be passed with the same structure
      cacheKeyFn: defaultCacheKeyFn,
      ...dataLoaderOptions,
    });
    loaders.set(cacheKey, loader);
  }

  return loader;
}

function fallbackLoadersFor<K, V, C>(
  operation: object,
  schema: object,
): Map<string, DataLoader<K, V, C>> {
  let loadersBySchema = fallbackLoadersByOperation.get(operation);
  if (loadersBySchema == null) {
    loadersBySchema = new WeakMap();
    fallbackLoadersByOperation.set(operation, loadersBySchema);
  }
  let loaders = loadersBySchema.get(schema);
  if (loaders == null) {
    loaders = new Map();
    loadersBySchema.set(schema, loaders);
  }
  return loaders as Map<string, DataLoader<K, V, C>>;
}

function withoutGatewayPath(info: GraphQLResolveInfo | undefined): GraphQLResolveInfo | undefined {
  return info == null ? info : ({ ...info, path: undefined } as unknown as GraphQLResolveInfo);
}
