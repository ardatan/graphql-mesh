import CacheControlParser from 'cache-control-parser';
import type {
  DirectiveNode,
  DocumentNode,
  FragmentDefinitionNode,
  GraphQLCompositeType,
  GraphQLObjectType,
  GraphQLSchema,
  SelectionSetNode,
} from 'graphql';
import {
  getNamedType,
  getOperationAST,
  isCompositeType,
  isInterfaceType,
  isObjectType,
  isUnionType,
  Kind,
  TypeInfo,
  visit,
  visitWithTypeInfo,
} from 'graphql';
import { isAsyncIterable } from '@envelop/core';
import { defaultBuildResponseCacheKey } from '@envelop/response-cache';
import type { GatewayContext, GatewayPlugin } from '@graphql-hive/gateway-runtime';
import { process } from '@graphql-mesh/cross-helpers';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import type { KeyValueCache, YamlConfig } from '@graphql-mesh/types';
import { getHeadersObj } from '@graphql-mesh/utils';
import { getDirective } from '@graphql-tools/utils';
import type { UseResponseCacheParameter } from '@graphql-yoga/plugin-response-cache';
import { useResponseCache } from '@graphql-yoga/plugin-response-cache';
import { handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';
import {
  collectQueryFieldCacheTags,
  extractEntityCacheTagsAndStripResult,
  getCacheTagEntryId,
  getSchemaCacheTagHints,
  injectCacheTagKeyFields,
  invalidateResponseCacheByTags,
} from './cache-tag.js';

export { invalidateResponseCacheByTags };

type CacheControlScope = 'PUBLIC' | 'PRIVATE';

interface CacheControlDirectiveHint {
  maxAgeMs?: number;
  scope?: CacheControlScope;
  inheritMaxAge?: boolean;
}

interface SchemaCacheControlHints {
  types: Map<string, CacheControlDirectiveHint>;
  fields: Map<string, CacheControlDirectiveHint>;
}

const schemaCacheControlCache = new WeakMap<GraphQLSchema, SchemaCacheControlHints>();

function readCacheControlHint(
  schema: GraphQLSchema,
  node: Parameters<typeof getDirective>[1],
): CacheControlDirectiveHint | undefined {
  const annotations = getDirective(schema, node, 'cacheControl');
  if (!annotations || annotations.length === 0) {
    return undefined;
  }
  let maxAgeMs: number | undefined;
  let scope: CacheControlScope | undefined;
  let inheritMaxAge: boolean | undefined;
  for (const annotation of annotations) {
    if (annotation.inheritMaxAge === true) {
      inheritMaxAge = true;
      maxAgeMs = undefined;
    } else if (typeof annotation.maxAge === 'number' && !Number.isNaN(annotation.maxAge)) {
      maxAgeMs = annotation.maxAge * 1000;
    }
    if (annotation.scope === 'PUBLIC' || annotation.scope === 'PRIVATE') {
      scope = annotation.scope;
    }
  }
  if (maxAgeMs === undefined && scope === undefined && inheritMaxAge === undefined) {
    return undefined;
  }
  return { maxAgeMs, scope, inheritMaxAge };
}

function isValidTtl(value: unknown): value is number {
  return typeof value === 'number' && !Number.isNaN(value);
}

function getSchemaCacheControlHints(schema: GraphQLSchema): SchemaCacheControlHints {
  const cached = schemaCacheControlCache.get(schema);
  if (cached) {
    return cached;
  }
  const types = new Map<string, CacheControlDirectiveHint>();
  const fields = new Map<string, CacheControlDirectiveHint>();
  if (schema.getDirective('cacheControl')) {
    for (const type of Object.values(schema.getTypeMap())) {
      if (type.name.startsWith('__') || !isCompositeType(type)) {
        continue;
      }
      const typeHint = readCacheControlHint(schema, type);
      if (typeHint) {
        types.set(type.name, typeHint);
      }
      if (isObjectType(type) || isInterfaceType(type)) {
        for (const [fieldName, field] of Object.entries(type.getFields())) {
          const fieldHint = readCacheControlHint(schema, field);
          if (fieldHint) {
            fields.set(`${type.name}.${fieldName}`, fieldHint);
          }
        }
      }
    }
  }
  const hints: SchemaCacheControlHints = { types, fields };
  schemaCacheControlCache.set(schema, hints);
  return hints;
}

function evalBooleanDirectiveArg(
  directive: DirectiveNode,
  variableValues: Record<string, unknown> | null | undefined,
  variableDefaults: Map<string, boolean>,
): boolean | undefined {
  const ifArg = directive.arguments?.find(arg => arg.name.value === 'if');
  if (!ifArg) {
    return undefined;
  }
  if (ifArg.value.kind === Kind.BOOLEAN) {
    return ifArg.value.value;
  }
  if (ifArg.value.kind === Kind.VARIABLE) {
    const varName = ifArg.value.name.value;
    if (variableValues && Object.prototype.hasOwnProperty.call(variableValues, varName)) {
      const value = variableValues[varName];
      if (typeof value === 'boolean') {
        return value;
      }
    }
    return variableDefaults.get(varName);
  }
  return undefined;
}

function shouldIncludeNode(
  node: { directives?: readonly DirectiveNode[] },
  variableValues: Record<string, unknown> | null | undefined,
  variableDefaults: Map<string, boolean>,
): boolean {
  if (!node.directives?.length) {
    return true;
  }
  for (const directive of node.directives) {
    if (directive.name.value === 'skip') {
      if (evalBooleanDirectiveArg(directive, variableValues, variableDefaults) === true) {
        return false;
      }
    } else if (directive.name.value === 'include') {
      if (evalBooleanDirectiveArg(directive, variableValues, variableDefaults) === false) {
        return false;
      }
    }
  }
  return true;
}

function applyCacheControlOperationHints(params: {
  schema: GraphQLSchema;
  document: DocumentNode;
  operationName?: string | null;
  variableValues?: Record<string, unknown> | null;
  configuredScopePerCoordinate: Record<string, CacheControlScope>;
  configuredTtlPerCoordinate: Record<string, number>;
  onPrivate: () => void;
  onTtl: (ttlMs: number) => void;
}) {
  const {
    schema,
    document,
    operationName,
    variableValues,
    configuredScopePerCoordinate,
    configuredTtlPerCoordinate,
    onPrivate,
    onTtl,
  } = params;
  const operation = getOperationAST(document, operationName ?? undefined);
  if (!operation || operation.operation !== 'query') {
    return;
  }
  const rootType = schema.getQueryType();
  if (!rootType) {
    return;
  }
  const schemaHints = getSchemaCacheControlHints(schema);
  if (
    schemaHints.types.size === 0 &&
    schemaHints.fields.size === 0 &&
    Object.keys(configuredScopePerCoordinate).length === 0 &&
    Object.keys(configuredTtlPerCoordinate).length === 0
  ) {
    return;
  }

  const variableDefaults = new Map<string, boolean>();
  if (operation.variableDefinitions) {
    for (const varDef of operation.variableDefinitions) {
      if (varDef.defaultValue?.kind === Kind.BOOLEAN) {
        variableDefaults.set(varDef.variable.name.value, varDef.defaultValue.value);
      }
    }
  }

  const fragmentsByName = new Map<string, FragmentDefinitionNode>();
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragmentsByName.set(def.name.value, def);
    }
  }

  function getTypeScope(typeName: string): CacheControlScope | undefined {
    return schemaHints.types.get(typeName)?.scope ?? configuredScopePerCoordinate[typeName];
  }

  function getTypeTtlMs(typeName: string): number | undefined {
    const hint = schemaHints.types.get(typeName);
    if (hint?.inheritMaxAge) {
      return undefined;
    }
    if (isValidTtl(hint?.maxAgeMs)) {
      return hint.maxAgeMs;
    }
    const configured = configuredTtlPerCoordinate[typeName];
    return isValidTtl(configured) ? configured : undefined;
  }

  function getFieldScope(coordinate: string): CacheControlScope | undefined {
    return schemaHints.fields.get(coordinate)?.scope ?? configuredScopePerCoordinate[coordinate];
  }

  function getFieldTtlMs(coordinate: string): number | undefined {
    const hint = schemaHints.fields.get(coordinate);
    if (hint?.inheritMaxAge) {
      return undefined;
    }
    if (isValidTtl(hint?.maxAgeMs)) {
      return hint.maxAgeMs;
    }
    const configured = configuredTtlPerCoordinate[coordinate];
    return isValidTtl(configured) ? configured : undefined;
  }

  const visitedFragments = new Set<string>();

  function getConcreteObjectTypes(type: GraphQLCompositeType): readonly GraphQLObjectType[] {
    if (isObjectType(type)) {
      return [type];
    }
    return schema.getPossibleTypes(type);
  }

  function intersectConcreteTypes(
    current: readonly GraphQLObjectType[],
    next: readonly GraphQLObjectType[],
  ): GraphQLObjectType[] {
    if (current.length === 0 || next.length === 0) {
      return [];
    }
    const nextSet = new Set(next);
    return current.filter(type => nextSet.has(type));
  }

  function walkSelectionSet(
    selectionSet: SelectionSetNode,
    parentType: GraphQLCompositeType,
    applicableTypes: readonly GraphQLObjectType[],
  ) {
    if (applicableTypes.length === 0) {
      return;
    }
    if (getTypeScope(parentType.name) === 'PRIVATE') {
      onPrivate();
    }
    if (isInterfaceType(parentType) || isUnionType(parentType)) {
      const parentAbstractTtl = getTypeTtlMs(parentType.name);
      if (parentAbstractTtl != null) {
        onTtl(parentAbstractTtl);
      }
    }
    for (const selection of selectionSet.selections) {
      if (!shouldIncludeNode(selection, variableValues, variableDefaults)) {
        continue;
      }
      if (selection.kind === Kind.FIELD) {
        const fieldName = selection.name.value;
        if (fieldName.startsWith('__')) {
          continue;
        }
        if (!isObjectType(parentType) && !isInterfaceType(parentType)) {
          continue;
        }
        const fieldDef = parentType.getFields()[fieldName];
        if (!fieldDef) {
          continue;
        }
        const coordinate = `${parentType.name}.${fieldName}`;
        const directFieldScope = getFieldScope(coordinate);
        if (directFieldScope === 'PRIVATE') {
          onPrivate();
        }
        const directFieldHint = schemaHints.fields.get(coordinate);
        const hasDirectFieldTtl =
          isValidTtl(directFieldHint?.maxAgeMs) ||
          directFieldHint?.inheritMaxAge === true ||
          isValidTtl(configuredTtlPerCoordinate[coordinate]);
        if (isObjectType(parentType)) {
          for (const iface of parentType.getInterfaces()) {
            const ifaceCoordinate = `${iface.name}.${fieldName}`;
            if (directFieldScope == null && getFieldScope(ifaceCoordinate) === 'PRIVATE') {
              onPrivate();
            }
            if (!hasDirectFieldTtl) {
              const ifaceFieldTtl = getFieldTtlMs(ifaceCoordinate);
              if (ifaceFieldTtl != null) {
                onTtl(ifaceFieldTtl);
              }
            }
          }
        }
        const returnNamedType = getNamedType(fieldDef.type);
        let childApplicableTypes: readonly GraphQLObjectType[] | undefined;
        if (isInterfaceType(parentType)) {
          const narrowedChildTypes = new Set<GraphQLObjectType>();
          for (const possibleType of applicableTypes) {
            const concreteCoordinate = `${possibleType.name}.${fieldName}`;
            const concreteFieldScope = getFieldScope(concreteCoordinate);
            if (concreteFieldScope === 'PRIVATE') {
              onPrivate();
            } else if (concreteFieldScope == null) {
              for (const concreteIface of possibleType.getInterfaces()) {
                if (getFieldScope(`${concreteIface.name}.${fieldName}`) === 'PRIVATE') {
                  onPrivate();
                  break;
                }
              }
            }
            const concreteFieldHint = schemaHints.fields.get(concreteCoordinate);
            const hasConcreteDirectFieldTtl =
              isValidTtl(concreteFieldHint?.maxAgeMs) ||
              concreteFieldHint?.inheritMaxAge === true ||
              isValidTtl(configuredTtlPerCoordinate[concreteCoordinate]);
            if (hasConcreteDirectFieldTtl) {
              const concreteFieldTtl = getFieldTtlMs(concreteCoordinate);
              if (concreteFieldTtl != null) {
                onTtl(concreteFieldTtl);
              }
            } else {
              for (const concreteIface of possibleType.getInterfaces()) {
                const concreteIfaceTtl = getFieldTtlMs(`${concreteIface.name}.${fieldName}`);
                if (concreteIfaceTtl != null) {
                  onTtl(concreteIfaceTtl);
                }
              }
            }
            const concreteFieldDef = possibleType.getFields()[fieldName];
            if (concreteFieldDef) {
              const concreteReturnType = getNamedType(concreteFieldDef.type);
              if (isCompositeType(concreteReturnType)) {
                if (getTypeScope(concreteReturnType.name) === 'PRIVATE') {
                  onPrivate();
                }
                const concreteReturnTtl = getTypeTtlMs(concreteReturnType.name);
                if (concreteReturnTtl != null) {
                  onTtl(concreteReturnTtl);
                }
                for (const childConcrete of getConcreteObjectTypes(concreteReturnType)) {
                  narrowedChildTypes.add(childConcrete);
                }
              }
            }
          }
          childApplicableTypes = [...narrowedChildTypes];
        }
        if (isCompositeType(returnNamedType)) {
          if (getTypeScope(returnNamedType.name) === 'PRIVATE') {
            onPrivate();
          }
          if (isInterfaceType(returnNamedType) || isUnionType(returnNamedType)) {
            const abstractTtl = getTypeTtlMs(returnNamedType.name);
            if (abstractTtl != null) {
              onTtl(abstractTtl);
            }
          }
          if (selection.selectionSet) {
            walkSelectionSet(
              selection.selectionSet,
              returnNamedType,
              childApplicableTypes ?? getConcreteObjectTypes(returnNamedType),
            );
          }
        }
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        const fragType = selection.typeCondition
          ? schema.getType(selection.typeCondition.name.value)
          : parentType;
        if (fragType && isCompositeType(fragType)) {
          const nextApplicable = selection.typeCondition
            ? intersectConcreteTypes(applicableTypes, getConcreteObjectTypes(fragType))
            : applicableTypes;
          if (nextApplicable.length > 0) {
            walkSelectionSet(selection.selectionSet, fragType, nextApplicable);
          }
        }
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragName = selection.name.value;
        const fragment = fragmentsByName.get(fragName);
        if (!fragment) {
          continue;
        }
        const fragType = schema.getType(fragment.typeCondition.name.value);
        if (fragType && isCompositeType(fragType)) {
          const nextApplicable = intersectConcreteTypes(
            applicableTypes,
            getConcreteObjectTypes(fragType),
          );
          if (nextApplicable.length === 0) {
            continue;
          }
          const unvisitedTypes = nextApplicable.filter(
            type => !visitedFragments.has(`${fragName}:${type.name}`),
          );
          if (unvisitedTypes.length === 0) {
            continue;
          }
          for (const type of unvisitedTypes) {
            visitedFragments.add(`${fragName}:${type.name}`);
          }
          walkSelectionSet(fragment.selectionSet, fragType, unvisitedTypes);
        }
      }
    }
  }

  walkSelectionSet(operation.selectionSet, rootType, [rootType]);
}

/** Glob patterns such as `Query.*` in TTL maps (Mesh schema selectors). */
function isMeshSchemaSelector(coordinate: string): boolean {
  return coordinate.includes('*');
}

function matchSelectorSegment(pattern: string, value: string): boolean {
  if (pattern === '*') {
    return true;
  }
  if (!pattern.includes('*')) {
    return pattern === value;
  }
  const escaped = pattern.replace(/[.+?^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  return new RegExp(`^${escaped}$`).test(value);
}

/** Match a Mesh selector (e.g. `Query.*`) against a Spec field coordinate (`Query.users`). */
export function matchMeshSchemaSelector(selector: string, schemaCoordinate: string): boolean {
  const selectorParts = selector.split('.');
  const coordinateParts = schemaCoordinate.split('.');
  if (selectorParts.length !== coordinateParts.length) {
    return false;
  }
  for (let i = 0; i < selectorParts.length; i++) {
    if (!matchSelectorSegment(selectorParts[i], coordinateParts[i])) {
      return false;
    }
  }
  return true;
}

function partitionTtlCoordinates(ttlPerSchemaCoordinate: Record<string, number>): {
  exact: Record<string, number>;
  selectors: Array<{ coordinate: string; ttl: number }>;
} {
  const exact: Record<string, number> = {};
  const selectors: Array<{ coordinate: string; ttl: number }> = [];
  for (const [coordinate, ttl] of Object.entries(ttlPerSchemaCoordinate)) {
    if (isMeshSchemaSelector(coordinate)) {
      selectors.push({ coordinate, ttl });
    } else {
      exact[coordinate] = ttl;
    }
  }
  return { exact, selectors };
}

function applyMeshSelectorTtls(params: {
  schema: GraphQLSchema;
  document: DocumentNode;
  operationName?: string | null;
  selectors: Array<{ coordinate: string; ttl: number }>;
  context: GatewayContext;
  checkTtl: (context: GatewayContext, ttl: number) => void;
}) {
  const { schema, document, operationName, selectors, context, checkTtl } = params;
  if (selectors.length === 0) {
    return;
  }
  const operation = getOperationAST(document, operationName ?? undefined);
  if (!operation) {
    return;
  }
  const typeInfo = new TypeInfo(schema);
  visit(
    document,
    visitWithTypeInfo(typeInfo, {
      OperationDefinition(node) {
        // Only the selected operation may contribute selector TTLs.
        if (node !== operation) {
          return false;
        }
      },
      Field(node) {
        const parentType = typeInfo.getParentType();
        if (!parentType) {
          return;
        }
        const schemaCoordinate = `${parentType.name}.${node.name.value}`;
        for (const { coordinate, ttl } of selectors) {
          if (matchMeshSchemaSelector(coordinate, schemaCoordinate)) {
            checkTtl(context, ttl);
          }
        }
      },
    }),
  );
}

/**
 * Yoga calls session/enabled as `(request, context)`.
 * `request.headers` is a Fetch `Headers` instance which string interpolation cannot read
 * with `{context.headers.foo}` — convert to a plain/lookup object first.
 */
function getContextWithHeaders(request?: Request, context?: Record<string, any>) {
  const headersSource = context?.headers ?? request?.headers;
  const headers = headersSource != null ? getHeadersObj(headersSource) : {};
  return {
    ...context,
    headers,
    request,
  };
}

function generateSessionIdFactory(sessionIdDef?: string | null) {
  if (sessionIdDef == null) {
    return function voidSession(): null {
      return null;
    };
  }
  return function session(request: Request, context?: Record<string, any>) {
    return stringInterpolator.parse(sessionIdDef, {
      context: getContextWithHeaders(request, context),
      env: process.env,
    });
  };
}

function generateEnabledFactory(ifDef: string) {
  return function enabled(request: Request, context?: Record<string, any>) {
    // eslint-disable-next-line no-new-func
    return new Function('context', `return ${ifDef}`)(getContextWithHeaders(request, context));
  };
}

function getBuildResponseCacheKey(
  cacheKeyDef: string,
): UseResponseCacheParameter['buildResponseCacheKey'] {
  return function buildResponseCacheKey(cacheKeyParameters) {
    const { request, context, ...rest } = cacheKeyParameters;
    const contextWithHeaders = getContextWithHeaders(request, context as Record<string, any>);
    let cacheKey = stringInterpolator.parse(cacheKeyDef, {
      ...rest,
      request,
      context: contextWithHeaders,
      // Docs historically used `contextValue` (Envelop naming)
      contextValue: contextWithHeaders,
      env: process.env,
    });
    if (!cacheKey) {
      cacheKey = defaultBuildResponseCacheKey(cacheKeyParameters);
    }
    return cacheKey;
  };
}

function getShouldCacheResult(
  shouldCacheResultDef: string,
): UseResponseCacheParameter['shouldCacheResult'] {
  return function shouldCacheResult({ result }) {
    // eslint-disable-next-line no-new-func
    return new Function(`return ${shouldCacheResultDef}`)();
  };
}

function getCacheForResponseCache(
  meshCache?: KeyValueCache,
  pendingTagsByCacheKey?: Map<string, Set<string>>,
): UseResponseCacheParameter['cache'] {
  if (!meshCache) {
    throw new Error(
      'Response Cache is enabled, but no cache is configured. Please provide a cache instance through the `cache` option.',
    );
  }
  return {
    get(responseId) {
      return meshCache.get(`response-cache:${responseId}`);
    },
    set(responseId, data, entities, ttl) {
      const ttlConfig = Number.isFinite(ttl) ? { ttl: ttl / 1000 } : undefined;
      const jobs: PromiseLike<void>[] = [];
      const job = meshCache.set(`response-cache:${responseId}`, data, ttlConfig);
      if (isPromise(job)) {
        jobs.push(job);
      }
      for (const { typename, id } of entities) {
        const entryId = `${typename}.${id}`;
        const job1 = meshCache.set(`response-cache:${entryId}:${responseId}`, {}, ttlConfig);
        const job2 = meshCache.set(`response-cache:${responseId}:${entryId}`, {}, ttlConfig);
        if (isPromise(job1)) {
          jobs.push(job1);
        }
        if (isPromise(job2)) {
          jobs.push(job2);
        }
      }
      const tags = pendingTagsByCacheKey?.get(responseId);
      if (tags) {
        pendingTagsByCacheKey?.delete(responseId);
        for (const tag of tags) {
          const entryId = getCacheTagEntryId(tag);
          const job1 = meshCache.set(`response-cache:${entryId}:${responseId}`, {}, ttlConfig);
          const job2 = meshCache.set(`response-cache:${responseId}:${entryId}`, {}, ttlConfig);
          if (isPromise(job1)) {
            jobs.push(job1);
          }
          if (isPromise(job2)) {
            jobs.push(job2);
          }
        }
      }
      if (jobs.length === 0) {
        return undefined;
      }
      if (jobs.length === 1) {
        return jobs[0] as Promise<void>;
      }
      return Promise.all(jobs).then(() => undefined);
    },
    invalidate(entitiesToRemove) {
      const responseIdsToCheck = new Set<string>();
      const entitiesToRemoveJobs: PromiseLike<any>[] = [];
      for (const { typename, id } of entitiesToRemove) {
        const entryId = `${typename}.${id}`;
        const prefix = `response-cache:${entryId}:`;
        const job = handleMaybePromise(
          () => meshCache.getKeysByPrefix(prefix),
          cacheEntriesToDelete => {
            const jobs: PromiseLike<any>[] = [];
            for (const cacheEntryName of cacheEntriesToDelete) {
              const responseId = cacheEntryName.slice(prefix.length);
              responseIdsToCheck.add(responseId);
              const job = meshCache.delete(cacheEntryName);
              if (isPromise(job)) {
                jobs.push(job);
              }
            }
            if (jobs.length === 0) {
              return undefined;
            }
            if (jobs.length === 1) {
              return jobs[0];
            }
            return Promise.all(jobs);
          },
        );
        if (isPromise(job)) {
          entitiesToRemoveJobs.push(job);
        }
      }
      let promiseAllJob: PromiseLike<any> | undefined;
      if (entitiesToRemoveJobs.length === 1) {
        promiseAllJob = entitiesToRemoveJobs[0];
      } else if (entitiesToRemoveJobs.length > 0) {
        promiseAllJob = Promise.all(entitiesToRemoveJobs);
      }
      return handleMaybePromise(
        () => promiseAllJob,
        () => {
          const responseIdsToCheckJobs: PromiseLike<any>[] = [];
          for (const responseId of responseIdsToCheck) {
            const job = handleMaybePromise(
              () => meshCache.getKeysByPrefix(`response-cache:${responseId}:`),
              cacheEntries => {
                if (cacheEntries.length !== 0) {
                  return meshCache.delete(`response-cache:${responseId}`);
                }
                return undefined;
              },
            );
            if (isPromise(job)) {
              responseIdsToCheckJobs.push(job);
            }
          }
          if (responseIdsToCheckJobs.length === 0) {
            return undefined;
          } else if (responseIdsToCheckJobs.length === 1) {
            return responseIdsToCheckJobs[0];
          }
          return Promise.all(responseIdsToCheckJobs);
        },
      );
    },
  };
}

export type ResponseCacheConfig = Omit<UseResponseCacheParameter, 'cache'> & {
  /**
   * The Mesh cache instance to use for storing the response cache.
   *
   * The cache should be provided from the Mesh context:
   * ```ts
   * defineConfig({
   *   plugins: ctx => [
   *     useMeshResponseCache({ ...ctx })
   *   ]
   * })
   * ```
   */
  cache: KeyValueCache;
};

/**
 * Response cache plugin for GraphQL Mesh / Gateway.
 *
 * `ttlPerCoordinate` accepts Spec Schema Coordinates (`Type`, `Type.field`) and Mesh selectors
 * with `*` (e.g. `Query.*`). Exact keys go to Yoga/Envelop; selectors are matched by Mesh.
 */
export default function useMeshResponseCache(
  options: ResponseCacheConfig | (YamlConfig.ResponseCacheConfig & { cache?: KeyValueCache }),
): GatewayPlugin {
  const ttlPerType: Record<string, number> = { ...(options as ResponseCacheConfig).ttlPerType };
  const ttlPerSchemaCoordinate: Record<string, number> = {
    ...(options as ResponseCacheConfig).ttlPerSchemaCoordinate,
  };
  const configuredScopePerCoordinate: Record<string, CacheControlScope> = {
    ...(options as ResponseCacheConfig).scopePerSchemaCoordinate,
  };

  const { ttlPerCoordinate } = options as YamlConfig.ResponseCacheConfig;
  if (ttlPerCoordinate) {
    for (const ttlConfig of ttlPerCoordinate) {
      ttlPerSchemaCoordinate[ttlConfig.coordinate] = ttlConfig.ttl;
    }
  }

  const { exact: exactTtlPerSchemaCoordinate, selectors: meshSchemaSelectors } =
    partitionTtlCoordinates(ttlPerSchemaCoordinate);

  // Normalize ttlPerType and ttlPerSchemaCoordinate with Envelop's precedence
  // (valid finite ttlPerType entries override conflicting exact coordinates)
  // before passing to either consumer.
  const validTtlPerType = Object.fromEntries(
    Object.entries(ttlPerType).filter(([, ttl]) => typeof ttl === 'number' && Number.isFinite(ttl)),
  );
  const configuredTtlPerCoordinate: Record<string, number> = {
    ...exactTtlPerSchemaCoordinate,
    ...validTtlPerType,
  };

  // Envelop default when `ttl` is omitted (see @envelop/response-cache).
  const configuredGlobalTtl =
    'ttl' in options && options.ttl != null ? (options.ttl as number) : Number.POSITIVE_INFINITY;

  // Selector / coordinate-like TTLs (Mesh globs), @cacheControl abstract/interface hints,
  // private-scope flags, resolved session IDs, upstream Cache-Control caps, and @cacheTag state.
  const selectorTtlByContext = new WeakMap<object, number>();
  const directiveTtlByContext = new WeakMap<object, number>();
  const privateOperationByContext = new WeakMap<object, boolean>();
  const sessionIdByContext = new WeakMap<object, string | null | undefined>();
  const sessionIdByRequest = new WeakMap<Request, string | null | undefined>();
  const headerTtlByContext = new WeakMap<object, number>();
  const resolvedTtlByContext = new WeakMap<object, number>();
  const operationTagsByContext = new WeakMap<object, Set<string>>();
  const pendingTagsByCacheKey = new Map<string, Set<string>>();

  function takeMinTtl(map: WeakMap<object, number>, context: object, ttl: number) {
    if (!isValidTtl(ttl)) {
      return;
    }
    const current = map.get(context);
    if (current == null || ttl < current) {
      map.set(context, ttl);
    }
  }

  const enabledFn =
    'enabled' in options && typeof options.enabled === 'function'
      ? options.enabled
      : 'if' in options && options.if
        ? generateEnabledFactory(options.if)
        : undefined;

  const baseSession =
    'session' in options && typeof options.session === 'function'
      ? options.session
      : 'sessionId' in options
        ? generateSessionIdFactory(options.sessionId)
        : () => null;

  const userShouldCacheResult =
    typeof options.shouldCacheResult === 'string'
      ? getShouldCacheResult(options.shouldCacheResult)
      : options.shouldCacheResult;

  // @ts-expect-error - GatewayPlugin types
  const plugin: GatewayPlugin = useResponseCache({
    includeExtensionMetadata:
      options.includeExtensionMetadata != null
        ? options.includeExtensionMetadata
        : process.env.DEBUG === '1',
    enabled: enabledFn,
    buildResponseCacheKey:
      'cacheKey' in options ? getBuildResponseCacheKey(options.cacheKey) : undefined,

    ...options,

    session(request, context) {
      return handleMaybePromise(
        () => baseSession(request, context),
        resolvedSessionId => {
          if (context && typeof context === 'object') {
            sessionIdByContext.set(context as object, resolvedSessionId);
          }
          if (request && typeof request === 'object') {
            sessionIdByRequest.set(request, resolvedSessionId);
          }
          return resolvedSessionId;
        },
      );
    },

    shouldCacheResult(params) {
      const ctx = params.context as (Record<string, unknown> & { request?: Request }) | undefined;
      let shouldCache: boolean;
      if (ctx && privateOperationByContext.get(ctx)) {
        const resolvedSessionId = sessionIdByContext.has(ctx)
          ? sessionIdByContext.get(ctx)
          : ctx.request && sessionIdByRequest.has(ctx.request)
            ? sessionIdByRequest.get(ctx.request)
            : undefined;
        if (!resolvedSessionId) {
          return false;
        }
      }
      if (userShouldCacheResult) {
        shouldCache = userShouldCacheResult(params);
      } else {
        shouldCache = !params.result.errors?.length;
      }
      if (shouldCache && ctx && resolvedTtlByContext.get(ctx) !== 0) {
        const tags = operationTagsByContext.get(ctx);
        if (tags && tags.size > 0) {
          pendingTagsByCacheKey.set(params.cacheKey, tags);
        }
      }
      return shouldCache;
    },
    cache: getCacheForResponseCache(options.cache, pendingTagsByCacheKey),
    ttlPerType: undefined,
    ttlPerSchemaCoordinate: { ...configuredTtlPerCoordinate },
    scopePerSchemaCoordinate: { ...configuredScopePerCoordinate },
    // Pass Infinity so Envelop's `currentTtl ?? globalTtl` never folds the configured
    // global into `onTtl`'s value. That way `ttl === Infinity` means "no explicit
    // Envelop constraint", and an explicit exact `0` stays distinguishable from global `0`.
    ttl: Number.POSITIVE_INFINITY,
    onTtl({ ttl, context }) {
      const selectorTtl = selectorTtlByContext.get(context as object);
      const directiveTtl = directiveTtlByContext.get(context as object);
      const headerTtl = headerTtlByContext.get(context as object);
      const envelopHasConstraint = ttl !== Number.POSITIVE_INFINITY;

      // 1) Resolve minimum of explicit coordinate/selector/directive constraints,
      //    else fall back to configured global.
      let resolved: number | undefined;
      if (envelopHasConstraint) {
        resolved = ttl;
      }
      if (selectorTtl != null) {
        resolved = resolved == null ? selectorTtl : Math.min(resolved, selectorTtl);
      }
      if (directiveTtl != null && directiveTtl !== Number.POSITIVE_INFINITY) {
        resolved = resolved == null ? directiveTtl : Math.min(resolved, directiveTtl);
      }
      if (resolved == null) {
        resolved = configuredGlobalTtl;
      }

      // 2) Upstream Cache-Control may only shorten the resolved TTL.
      const finalTtl = headerTtl != null ? Math.min(resolved, headerTtl) : resolved;
      if (context && typeof context === 'object') {
        resolvedTtlByContext.set(context as object, finalTtl);
      }
      return finalTtl;
    },
  });

  const envelopOnExecute = plugin.onExecute;
  plugin.onExecute = function onExecuteWithMeshSelectors(payload) {
    const context = payload.args.contextValue as GatewayContext;
    if (context && typeof context === 'object') {
      // Clear per-attempt state so retries (e.g. SCHEMA_RELOAD reusing the same context)
      // compute TTL, privacy, and tags strictly from the current schema and execution attempt.
      selectorTtlByContext.delete(context as object);
      directiveTtlByContext.delete(context as object);
      privateOperationByContext.delete(context as object);
      headerTtlByContext.delete(context as object);
      resolvedTtlByContext.delete(context as object);
      operationTagsByContext.delete(context as object);
    }
    if (meshSchemaSelectors.length > 0) {
      applyMeshSelectorTtls({
        schema: payload.args.schema,
        document: payload.args.document,
        operationName: payload.args.operationName,
        selectors: meshSchemaSelectors,
        context,
        checkTtl: (ctx, ttl) => takeMinTtl(selectorTtlByContext, ctx as object, ttl),
      });
    }
    if (context && typeof context === 'object') {
      applyCacheControlOperationHints({
        schema: payload.args.schema,
        document: payload.args.document,
        operationName: payload.args.operationName,
        variableValues: payload.args.variableValues as Record<string, unknown> | null | undefined,
        configuredScopePerCoordinate,
        configuredTtlPerCoordinate,
        onPrivate: () => {
          privateOperationByContext.set(context as object, true);
        },
        onTtl: ttl => takeMinTtl(directiveTtlByContext, context as object, ttl),
      });
    }
    const cacheTagHints = getSchemaCacheTagHints(payload.args.schema);
    if (
      cacheTagHints.hasAnyTags &&
      (!enabledFn || enabledFn((context as { request?: Request })?.request as Request, context))
    ) {
      const operation = getOperationAST(
        payload.args.document,
        payload.args.operationName ?? undefined,
      );
      if (operation?.operation === 'query') {
        const queryTags = collectQueryFieldCacheTags({
          schema: payload.args.schema,
          document: payload.args.document,
          operationName: payload.args.operationName,
          variableValues: payload.args.variableValues as Record<string, unknown> | null | undefined,
          hints: cacheTagHints,
        });
        if (context && typeof context === 'object' && queryTags.size > 0) {
          operationTagsByContext.set(context as object, queryTags);
        }
        if (cacheTagHints.hasAnyObjectTags) {
          const baseExecuteFn = payload.executeFn;
          payload.setExecuteFn(execArgs => {
            const augmentedDoc = injectCacheTagKeyFields(
              execArgs.document,
              execArgs.schema,
              cacheTagHints,
              execArgs.operationName,
            );
            return handleMaybePromise(
              () => baseExecuteFn({ ...execArgs, document: augmentedDoc }),
              execResult => {
                if (!execResult || isAsyncIterable(execResult) || !execResult.data) {
                  return execResult;
                }
                const { data, tags } = extractEntityCacheTagsAndStripResult(
                  execResult.data,
                  cacheTagHints,
                );
                if (context && typeof context === 'object' && tags.size > 0) {
                  let existing = operationTagsByContext.get(context as object);
                  if (!existing) {
                    existing = new Set();
                    operationTagsByContext.set(context as object, existing);
                  }
                  for (const tag of tags) {
                    existing.add(tag);
                  }
                }
                return { ...execResult, data };
              },
            );
          });
        }
      } else if (
        operation?.operation === 'mutation' &&
        options.invalidateViaMutation !== false &&
        cacheTagHints.hasAnyObjectTags &&
        options.cache
      ) {
        const meshCache = options.cache;
        const baseExecuteFn = payload.executeFn;
        payload.setExecuteFn(execArgs => {
          const augmentedDoc = injectCacheTagKeyFields(
            execArgs.document,
            execArgs.schema,
            cacheTagHints,
            execArgs.operationName,
          );
          return handleMaybePromise(
            () => baseExecuteFn({ ...execArgs, document: augmentedDoc }),
            execResult => {
              if (!execResult || isAsyncIterable(execResult) || !execResult.data) {
                return execResult;
              }
              const { data, tags } = extractEntityCacheTagsAndStripResult(
                execResult.data,
                cacheTagHints,
              );
              const cleanedResult = { ...execResult, data };
              if (tags.size > 0) {
                return handleMaybePromise(
                  () => invalidateResponseCacheByTags(meshCache, tags),
                  () => cleanedResult,
                );
              }
              return cleanedResult;
            },
          );
        });
      }
    }
    return envelopOnExecute?.call(this, payload);
  };

  plugin.onFetch = function ({ executionRequest, context }) {
    // Only if it is a subgraph request
    if (executionRequest && context) {
      return function onFetchDone({ response }) {
        const cacheControlHeader = response.headers.get('cache-control');
        if (cacheControlHeader != null) {
          const parsedCacheControl = CacheControlParser.parse(cacheControlHeader);
          if (parsedCacheControl['max-age'] != null) {
            const maxAgeInSeconds = parsedCacheControl['max-age'];
            const maxAgeInMs = maxAgeInSeconds * 1000;
            takeMinTtl(headerTtlByContext, context as object, maxAgeInMs);
          }
          if (parsedCacheControl['s-maxage'] != null) {
            const sMaxAgeInSeconds = parsedCacheControl['s-maxage'];
            const sMaxAgeInMs = sMaxAgeInSeconds * 1000;
            takeMinTtl(headerTtlByContext, context as object, sMaxAgeInMs);
          }
        }
      };
    }
  };
  return plugin;
}
