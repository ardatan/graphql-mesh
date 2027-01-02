import {
  getNullableType,
  GraphQLError,
  isAbstractType,
  isCompositeType,
  isLeafType,
  isListType,
  isNonNullType,
  locatedError,
  responsePathAsArray,
  type GraphQLCompositeType,
  type GraphQLList,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';
import { relocatedError, type Maybe } from '@graphql-tools/utils';
import { handleMaybePromise, isPromise } from '@whatwg-node/promise-helpers';
import {
  annotateExternalObject as annotateExternalObjectImport,
  isExternalObject as isExternalObjectImport,
  mergeFields as mergeFieldsImport,
} from './mergeFields.js';
import { type Subschema } from './Subschema.js';
import {
  type ExternalObject,
  type MergedTypeInfo,
  type StitchingInfo,
  type SubschemaConfig,
} from './types.js';

const annotateExternalObject = annotateExternalObjectImport;
const isExternalObject = isExternalObjectImport;
const mergeFields = mergeFieldsImport;

// V8 (Node 24): ~32 B per empty map vs ~192 B for Object.create(null).
const CompactFieldSubschemaMap =
  function CompactFieldSubschemaMap() {} as unknown as new () => object;

export function resolveExternalValue<TContext extends Record<string, any>>(
  result: any,
  unpathedErrors: Array<GraphQLError>,
  subschema: GraphQLSchema | SubschemaConfig<any, any, any, TContext>,
  context?: Record<string, any>,
  info?: GraphQLResolveInfo,
  returnType = getReturnType(info),
  skipTypeMerging?: boolean,
): any {
  const type = getNullableType(returnType);

  if (result instanceof Error) {
    return locateFieldError(result, info);
  }

  if (result == null) {
    // Only path-matching / genuinely unpathed errors — do not let a sibling
    // field's located error be consumed by an earlier null leaf.
    const reported = reportUnpathedErrorsViaNull(errorsMatchingResponsePath(unpathedErrors, info));
    if (reported != null || !unpathedErrors.length || !isNonNullType(returnType)) {
      return reported;
    }
    // This null fails the parent object, so graphql-js can skip the field that
    // owns the error. Report that error here, or only a generic one is left.
    return reportUnpathedErrorsViaNull(errorsWithinParent(unpathedErrors, info));
  }

  if (isLeafType(type)) {
    // Gateway doesn't need to know about errors in leaf values
    // If an enum value is invalid, it is an subschema error not a gateway error
    try {
      return type.parseValue(result);
    } catch {
      return null;
    }
  } else if (isCompositeType(type)) {
    const resolved = resolveExternalObject(
      type,
      result,
      unpathedErrors,
      subschema,
      context,
      info,
      skipTypeMerging,
    );
    if (!isPromise(resolved)) {
      return validateCompositeResult(resolved, type, info);
    }
    return handleMaybePromise(
      () => resolved,
      value => validateCompositeResult(value, type, info),
    );
  } else if (isListType(type)) {
    if (Array.isArray(result)) {
      return resolveExternalList(
        type,
        result,
        unpathedErrors,
        subschema,
        context,
        info,
        skipTypeMerging,
      );
    }
    return resolveExternalValue(
      result,
      unpathedErrors,
      subschema,
      context,
      info,
      type.ofType,
      skipTypeMerging,
    );
  }
}

function validateCompositeResult(
  value: ExternalObject,
  type: GraphQLCompositeType,
  info: GraphQLResolveInfo | undefined,
): ExternalObject | null {
  if (info && isAbstractType(type)) {
    if (value.__typename != null) {
      const resolvedType = info.schema.getType(value.__typename);
      if (!resolvedType) return null;
    }
    return value;
  }
  return value;
}

function resolveExternalObject<TContext extends Record<string, any>>(
  type: GraphQLCompositeType,
  object: any,
  unpathedErrors: Array<GraphQLError>,
  subschema: GraphQLSchema | SubschemaConfig<any, any, any, TContext>,
  context?: Record<string, any>,
  info?: GraphQLResolveInfo,
  skipTypeMerging?: boolean,
) {
  // if we have already resolved this object, for example, when the identical object appears twice
  // in a list, see https://github.com/ardatan/graphql-tools/issues/2304
  if (!isExternalObject(object)) {
    annotateExternalObject(
      object,
      unpathedErrors,
      subschema,
      Object.setPrototypeOf(new CompactFieldSubschemaMap(), null),
    );
  }
  if (skipTypeMerging || info == null) {
    return object;
  }

  const stitchingInfo = info.schema.extensions?.stitchingInfo as Maybe<StitchingInfo>;

  if (stitchingInfo == null) {
    return object;
  }

  // Within the stitching context, delegation to a stitched GraphQLSchema or SubschemaConfig
  // will be redirected to the appropriate Subschema object, from which merge targets can be queried.

  let mergedTypeInfo: MergedTypeInfo | undefined;
  const possibleTypeNames = [object.__typename, type.name];
  for (const possibleTypeName of possibleTypeNames) {
    if (
      possibleTypeName != null &&
      stitchingInfo.mergedTypes[possibleTypeName]?.targetSubschemas?.get(subschema as Subschema)
        ?.length
    ) {
      mergedTypeInfo = stitchingInfo.mergedTypes[possibleTypeName];
      break;
    }
  }

  if (!mergedTypeInfo) {
    for (const possibleTypeName of possibleTypeNames) {
      const potentialMergedTypeInfo = stitchingInfo.mergedTypes[possibleTypeName];
      if (potentialMergedTypeInfo != null) {
        let matched = false;
        for (const [
          sourceSubschema,
          targetSubschemas,
        ] of potentialMergedTypeInfo.targetSubschemas) {
          if (
            targetSubschemas.length &&
            sourceSubschema.name != null &&
            sourceSubschema.name === (subschema as Subschema).name
          ) {
            subschema = sourceSubschema as SubschemaConfig<any, any, any, TContext>;
            mergedTypeInfo = potentialMergedTypeInfo;
            matched = true;
            break;
          }
        }
        // Continue past merge metadata with no matching source; exit only after a match.
        if (matched) {
          break;
        }
      }
    }
  }

  // If there are no merge targets from the subschema, return.
  if (!mergedTypeInfo) {
    return object;
  }

  // the abstract type can have merge targets that dont know the concrete type at all,
  // like an @interfaceObject subgraph. those are reachable only through the abstract
  // type so we merge it too, otherwise their fields resolve to null
  const abstractMergedTypeInfo =
    mergedTypeInfo.typeName === type.name ? undefined : stitchingInfo.mergedTypes[type.name];
  const knowsConcreteType = (targetSubschema: Subschema) =>
    !!targetSubschema.transformedSchema.getType(object.__typename);
  if (
    abstractMergedTypeInfo?.targetSubschemas
      .get(subschema as Subschema)
      ?.some(targetSubschema => !knowsConcreteType(targetSubschema))
  ) {
    return handleMaybePromise(
      () => mergeFields(mergedTypeInfo, object, subschema as Subschema, context, info),
      () =>
        mergeFields(
          abstractMergedTypeInfo,
          object,
          subschema as Subschema,
          context,
          info,
          undefined,
          // the concrete merge above already covered these
          knowsConcreteType,
        ),
    );
  }

  return mergeFields(mergedTypeInfo, object, subschema as Subschema, context, info);
}

function resolveExternalList<TContext extends Record<string, any>>(
  type: GraphQLList<any>,
  list: Array<any>,
  unpathedErrors: Array<GraphQLError>,
  subschema: GraphQLSchema | SubschemaConfig<any, any, any, TContext>,
  context?: Record<string, any>,
  info?: GraphQLResolveInfo,
  skipTypeMerging?: boolean,
) {
  return list.map(listMember =>
    resolveExternalValue(
      listMember,
      unpathedErrors,
      subschema,
      context,
      info,
      type.ofType,
      skipTypeMerging,
    ),
  );
}

const reportedErrors = new WeakSet<GraphQLError>();

/**
 * Keep errors with no path, located errors on this field or its
 * ancestors/descendants (aliases + list indices), and foreign/invalid paths
 * that diverge at the root (e.g. `_entities.7.name` under `object.field1`).
 * Sibling located errors (same parent, different key) must not be attributed
 * to an unrelated null leaf.
 */
function errorsMatchingResponsePath(
  errors: Array<GraphQLError>,
  info: GraphQLResolveInfo | undefined,
): Array<GraphQLError> {
  if (info?.path == null) {
    return errors;
  }
  const fieldPath = responsePathAsArray(info.path);
  return errors.filter(error => {
    const ep = error.path;
    if (ep == null || ep.length === 0) {
      return true;
    }
    // Accept when one path is a prefix of the other (exact / ancestor /
    // descendant). Divergent keys after a shared parent are siblings — reject.
    // Diverging at index 0 is a foreign/invalid path — keep so it still surfaces.
    const n = Math.min(ep.length, fieldPath.length);
    for (let i = 0; i < n; i++) {
      if (ep[i] !== fieldPath[i]) {
        return i === 0;
      }
    }
    return true;
  });
}

/** Located errors at or below the object that owns the current field. */
function errorsWithinParent(
  errors: Array<GraphQLError>,
  info: GraphQLResolveInfo | undefined,
): Array<GraphQLError> {
  const parentPath = info?.path?.prev ? responsePathAsArray(info.path.prev) : [];
  return errors.filter(error => parentPath.every((key, i) => key === error.path?.[i]));
}

function locateForNullLeaf(error: GraphQLError): GraphQLError {
  return locatedError(error, undefined, error.path);
}

function aggregateLocated(errors: Array<GraphQLError>): GraphQLError | AggregateError {
  const located = errors.map(locateForNullLeaf);
  if (located.length === 1) {
    return located[0]!;
  }
  return new AggregateError(located, located.map(error => error.message).join(', \n'));
}

function reportUnpathedErrorsViaNull(unpathedErrors: Array<GraphQLError>) {
  if (!unpathedErrors.length) {
    return null;
  }
  const unreported: Array<GraphQLError> = [];
  for (const error of unpathedErrors) {
    if (!reportedErrors.has(error)) {
      unreported.push(error);
    }
  }
  if (!unreported.length) {
    return null;
  }

  const pathed = unreported.filter(e => e.path != null && e.path.length > 0);
  const genuinelyUnpathed = unreported.filter(e => e.path == null || e.path.length === 0);

  // Genuinely unpathed leftovers cannot be claimed by a later distinct path —
  // flush all of them now (alone or alongside the first matching pathed error)
  // so none are silently dropped when there is only one null leaf.
  // @graphql-tools/executor expands AggregateError into per-error response
  // entries (message + extensions); stock graphql-js joins the wrapper message.
  if (genuinelyUnpathed.length) {
    for (const error of genuinelyUnpathed) {
      reportedErrors.add(error);
    }
    if (pathed.length) {
      const first = pathed[0]!;
      reportedErrors.add(first);
      return aggregateLocated([first, ...genuinelyUnpathed]);
    }
    return aggregateLocated(genuinelyUnpathed);
  }

  // Pathed-only: one locatedError per null leaf so each path keeps extensions;
  // remaining pathed errors stay for later null leaves.
  const first = pathed[0]!;
  reportedErrors.add(first);
  return locateForNullLeaf(first);
}

/**
 * A merged list can store a field error before the item index is known, for
 * example `parts.stock`. Completing that field happens at the item, so the
 * error path has to name the item.
 */
function locateFieldError(error: Error, info: GraphQLResolveInfo | undefined) {
  if (!(error instanceof GraphQLError) || info?.path == null || error.path == null) {
    return error;
  }
  const currentPath = responsePathAsArray(info.path);
  if (
    error.path.length === currentPath.length &&
    error.path.every((segment, index) => segment === currentPath[index])
  ) {
    return error;
  }
  const errorNames = error.path.filter(segment => typeof segment !== 'number');
  const currentNames = currentPath.filter(segment => typeof segment !== 'number');
  // Only add a missing list index. A stored path that already names the item
  // stays as it is when this resolver's path has no index.
  if (
    currentPath.length > error.path.length &&
    errorNames.length === currentNames.length &&
    errorNames.every((segment, index) => segment === currentNames[index])
  ) {
    return relocatedError(error, currentPath);
  }
  // A stored path that already names the item stays as it is when this
  // resolver's path has no index.
  if (
    error.path.length > currentPath.length &&
    errorNames.length === currentNames.length &&
    errorNames.every((segment, index) => segment === currentNames[index])
  ) {
    return error;
  }
  // A batched request clears the caller path. A deferred field error can still
  // name the batch field, such as `users.bad` under the caller path `a.bad`.
  // Keep any descendant suffix, so `users.bad.bad` becomes `wrapper.user.bad.bad`.
  const callerField = currentPath[currentPath.length - 1];
  if (callerField == null) {
    return error;
  }
  let occurrence = 0;
  for (const segment of currentPath) {
    if (segment === callerField) {
      occurrence++;
    }
  }
  let seen = 0;
  let matched = -1;
  for (let index = 0; index < error.path.length; index++) {
    if (error.path[index] === callerField) {
      seen++;
      if (seen === occurrence) {
        matched = index;
        break;
      }
    }
  }
  if (matched === -1) {
    return error;
  }
  const nextPath = currentPath.concat(error.path.slice(matched + 1));
  if (
    nextPath.length === error.path.length &&
    nextPath.every((segment, index) => segment === error.path![index])
  ) {
    return error;
  }
  return relocatedError(error, nextPath);
}

function getReturnType(info: GraphQLResolveInfo | undefined): GraphQLOutputType {
  if (info == null) {
    throw new Error(`Return type cannot be inferred without a source schema.`);
  }
  return info.returnType;
}
