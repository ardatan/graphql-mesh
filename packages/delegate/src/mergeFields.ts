import {
  GraphQLError,
  isAbstractType,
  locatedError,
  type FieldNode,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import {
  collectFields as collectFieldsImport,
  memoize1 as memoize1Import,
  mergeDeep as mergeDeepImport,
  pathToArray as pathToArrayImport,
  promiseReduce as promiseReduceImport,
  relocatedError as relocatedErrorImport,
} from '@graphql-tools/utils';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import {
  getDelegatedClientKeys as getDelegatedClientKeysImport,
  storedKeyOf as storedKeyOfImport,
} from './clientKeys/delegatedClientKeys.js';
import { getCoercedVariableValues, getVariableValues } from './getCoercedVariableValues.js';
import { setOwnProp } from './isPrototypePollutingKey.js';
import { leftOverByDelegationPlan, PLAN_LEFT_OVER } from './leftOver.js';
import { type Subschema } from './Subschema.js';
import {
  FIELD_SUBSCHEMA_MAP_SYMBOL as FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT,
  OBJECT_SUBSCHEMA_SYMBOL as OBJECT_SUBSCHEMA_SYMBOL_IMPORT,
  UNPATHED_ERRORS_SYMBOL as UNPATHED_ERRORS_SYMBOL_IMPORT,
} from './symbols.js';
import { type ExternalObject, type MergedTypeInfo, type SubschemaConfig } from './types.js';

const getDelegatedClientKeys = getDelegatedClientKeysImport;
const storedKeyOf = storedKeyOfImport;
const collectFields = collectFieldsImport;
const memoize1 = memoize1Import;
const mergeDeep = mergeDeepImport;
const pathToArray = pathToArrayImport;
const promiseReduce = promiseReduceImport;
const relocatedError = relocatedErrorImport;
const FIELD_SUBSCHEMA_MAP_SYMBOL: typeof FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT =
  FIELD_SUBSCHEMA_MAP_SYMBOL_IMPORT;
const OBJECT_SUBSCHEMA_SYMBOL: typeof OBJECT_SUBSCHEMA_SYMBOL_IMPORT =
  OBJECT_SUBSCHEMA_SYMBOL_IMPORT;
const UNPATHED_ERRORS_SYMBOL: typeof UNPATHED_ERRORS_SYMBOL_IMPORT = UNPATHED_ERRORS_SYMBOL_IMPORT;

export function isExternalObject(data: any): data is ExternalObject {
  return data[UNPATHED_ERRORS_SYMBOL] !== undefined;
}

export function annotateExternalObject<TContext>(
  object: any,
  errors: Array<GraphQLError>,
  subschema: GraphQLSchema | SubschemaConfig<any, any, any, TContext> | undefined,
  subschemaMap: Record<string, GraphQLSchema | SubschemaConfig<any, any, any, Record<string, any>>>,
): ExternalObject {
  Object.defineProperties(object, {
    [OBJECT_SUBSCHEMA_SYMBOL]: { value: subschema, writable: true },
    [FIELD_SUBSCHEMA_MAP_SYMBOL]: { value: subschemaMap, writable: true },
    [UNPATHED_ERRORS_SYMBOL]: { value: errors, writable: true },
  });
  return object;
}

export function getSubschema(
  object: ExternalObject,
  responseKey: string,
): GraphQLSchema | SubschemaConfig {
  return object[FIELD_SUBSCHEMA_MAP_SYMBOL]?.[responseKey] ?? object[OBJECT_SUBSCHEMA_SYMBOL];
}

export function getUnpathedErrors(object: ExternalObject): Array<GraphQLError> {
  return object[UNPATHED_ERRORS_SYMBOL];
}

export const EMPTY_OBJECT = Object.create(null);

export const getActualFieldNodes = memoize1(function (fieldNode: FieldNode) {
  return [fieldNode];
});

const MERGED_OBJECT_PATH = Symbol.for('graphql-tools.delegate.mergedObjectPath');

/**
 * Record the path of the object a merge is loading fields onto.
 * `info.path` stays the path the resolver was called with.
 * A missing field is resolved with that field's info, so the object path drops
 * the field. An object field keeps its own path, including `Part.related: Part`.
 */
export function withMergedObjectPath(
  info: GraphQLResolveInfo,
  missingField: boolean,
): GraphQLResolveInfo {
  const path = missingField && info.path?.prev != null ? info.path.prev : info.path;
  return { ...info, [MERGED_OBJECT_PATH]: path } as GraphQLResolveInfo;
}

/**
 * Path of the object a merged type resolver is loading fields onto.
 * Callers mark that path with {@link withMergedObjectPath}. Without a mark,
 * `info.path` is already the object path.
 */
export function pathOfMergedObject(
  _mergedTypeName: string | undefined,
  info: GraphQLResolveInfo,
): GraphQLResolveInfo['path'] {
  return (
    (info as GraphQLResolveInfo & { [MERGED_OBJECT_PATH]?: GraphQLResolveInfo['path'] })[
      MERGED_OBJECT_PATH
    ] ?? info.path
  );
}

export function mergeFields<TContext>(
  mergedTypeInfo: MergedTypeInfo,
  object: any,
  sourceSubschema: Subschema<any, any, any, TContext>,
  context: any,
  info: GraphQLResolveInfo,
  fieldNodes = info.fieldNodes as FieldNode[],
  skipSubschema?: (subschema: Subschema) => boolean,
  missingField = false,
): MaybePromise<any> {
  info = withMergedObjectPath(info, missingField);
  const variableValues = getCoercedVariableValues(info.variableValues);
  const delegationMaps = mergedTypeInfo.delegationPlanBuilder(
    info.schema,
    sourceSubschema,
    variableValues != null && Object.keys(variableValues).length > 0
      ? variableValues
      : EMPTY_OBJECT,
    info.fragments != null && Object.keys(info.fragments).length > 0
      ? info.fragments
      : EMPTY_OBJECT,
    fieldNodes.length === 1 && fieldNodes[0] ? getActualFieldNodes(fieldNodes[0]) : fieldNodes,
    context,
    info,
    object,
  );

  const leftOver = leftOverByDelegationPlan.get(delegationMaps);
  if (leftOver) {
    // Symbol key — cannot pollute Object.prototype
    Reflect.set(object, PLAN_LEFT_OVER, leftOver);
  }

  return handleMaybePromise(
    () =>
      promiseReduce<Map<Subschema, SelectionSetNode>, any>(
        delegationMaps,
        (_, delegationMap) =>
          executeDelegationStage(
            mergedTypeInfo,
            skipSubschema
              ? new Map(
                  Array.from(delegationMap).filter(([subschema]) => !skipSubschema(subschema)),
                )
              : delegationMap,
            object,
            context,
            info,
          ),
        undefined,
      ),
    () => object,
  );
}

export function handleResolverResult(
  resolverResult: any,
  subschema: Subschema,
  selectionSet: SelectionSetNode,
  object: ExternalObject,
  combinedFieldSubschemaMap: Record<
    string,
    GraphQLSchema | SubschemaConfig<any, any, any, Record<string, any>>
  >,
  info: GraphQLResolveInfo,
  path: Array<string | number>,
  combinedErrors: Array<GraphQLError>,
) {
  if (resolverResult instanceof Error || resolverResult == null) {
    const schema = subschema.transformedSchema || info.schema;
    const type = schema.getType(object.__typename) as GraphQLObjectType;
    const { fields } = collectFields(
      schema,
      info.fragments,
      getVariableValues(info.variableValues),
      type,
      selectionSet,
    );
    const clientKeys = getDelegatedClientKeys(info);
    const nullResult: Record<string, any> = {};
    for (const [responseKey, fieldNodes] of fields) {
      const combinedPath = [...path, responseKey];
      const storedKey = storedKeyOf(fieldNodes[0]!, clientKeys);
      if (resolverResult instanceof GraphQLError) {
        if (resolverResult.message.includes('Cannot return null for non-nullable field')) {
          nullResult[storedKey] = null;
        } else {
          nullResult[storedKey] = relocatedError(resolverResult, combinedPath);
        }
      } else if (resolverResult instanceof Error) {
        nullResult[storedKey] = locatedError(resolverResult, fieldNodes, combinedPath);
      } else {
        nullResult[storedKey] = null;
      }
    }
    resolverResult = nullResult;
  } else {
    if (resolverResult[UNPATHED_ERRORS_SYMBOL]) {
      combinedErrors.push(...resolverResult[UNPATHED_ERRORS_SYMBOL]);
    }
  }

  const objectSubschema = resolverResult[OBJECT_SUBSCHEMA_SYMBOL];
  const fieldSubschemaMap = resolverResult[FIELD_SUBSCHEMA_MAP_SYMBOL];
  for (const responseKey in resolverResult) {
    // Only __proto__ is unsafe as a response key; constructor/prototype are
    // valid GraphQL field/alias names and must be preserved via own-property
    // writes (setOwnProp / defineProperty). Skip inherited enumerable junk.
    if (
      responseKey === '__proto__' ||
      !Object.prototype.hasOwnProperty.call(resolverResult, responseKey)
    ) {
      continue;
    }
    const existingPropValue = object[responseKey];
    const sourcePropValue = resolverResult[responseKey];
    if (
      responseKey === '__typename' &&
      existingPropValue !== sourcePropValue &&
      isAbstractType(subschema.transformedSchema.getType(sourcePropValue))
    ) {
      continue;
    }
    if (sourcePropValue != null || existingPropValue == null) {
      if (
        existingPropValue != null &&
        typeof existingPropValue === 'object' &&
        !(existingPropValue instanceof Error) &&
        Object.keys(existingPropValue).length > 0
      ) {
        if (
          Array.isArray(existingPropValue) &&
          Array.isArray(sourcePropValue) &&
          existingPropValue.length === sourcePropValue.length
        ) {
          setOwnProp(
            object,
            responseKey,
            existingPropValue.map((existingElement, index) =>
              sourcePropValue instanceof Error
                ? existingElement
                : mergeDeep([existingElement, sourcePropValue[index]], undefined, true, true),
            ),
          );
        } else if (!(sourcePropValue instanceof Error)) {
          setOwnProp(
            object,
            responseKey,
            mergeDeep([existingPropValue, sourcePropValue], undefined, true, true),
          );
        }
      } else {
        setOwnProp(object, responseKey, sourcePropValue);
      }
    }
    setOwnProp(
      combinedFieldSubschemaMap,
      responseKey,
      fieldSubschemaMap?.[responseKey] ?? objectSubschema ?? subschema,
    );
  }
}

function executeDelegationStage(
  mergedTypeInfo: MergedTypeInfo,
  delegationMap: Map<Subschema, SelectionSetNode>,
  object: ExternalObject,
  context: any,
  info: GraphQLResolveInfo,
): MaybePromise<void> {
  const combinedErrors = object[UNPATHED_ERRORS_SYMBOL];

  const path = pathToArray(pathOfMergedObject(mergedTypeInfo.typeName, info));

  const combinedFieldSubschemaMap = object[FIELD_SUBSCHEMA_MAP_SYMBOL];

  const jobs: Promise<any>[] = [];
  for (const [subschema, selectionSet] of delegationMap) {
    const schema = subschema.transformedSchema || info.schema;
    const type = schema.getType(object.__typename) as GraphQLObjectType;
    const resolver = mergedTypeInfo.resolvers.get(subschema);
    if (resolver) {
      try {
        const resolverResult$ = resolver(
          object,
          context,
          info,
          subschema,
          selectionSet,
          undefined,
          type,
        );
        if (isPromise(resolverResult$)) {
          jobs.push(
            resolverResult$.then(
              resolverResult =>
                handleResolverResult(
                  resolverResult,
                  subschema,
                  selectionSet,
                  object,
                  combinedFieldSubschemaMap,
                  info,
                  path,
                  combinedErrors,
                ),
              error =>
                handleResolverResult(
                  error,
                  subschema,
                  selectionSet,
                  object,
                  combinedFieldSubschemaMap,
                  info,
                  path,
                  combinedErrors,
                ),
            ),
          );
        } else {
          handleResolverResult(
            resolverResult$,
            subschema,
            selectionSet,
            object,
            combinedFieldSubschemaMap,
            info,
            path,
            combinedErrors,
          );
        }
      } catch (error) {
        handleResolverResult(
          error,
          subschema,
          selectionSet,
          object,
          combinedFieldSubschemaMap,
          info,
          path,
          combinedErrors,
        );
      }
    }
  }

  if (jobs.length) {
    if (jobs.length === 1) {
      return jobs[0];
    }
    return Promise.all(jobs) as any;
  }
}
