import {
  getNamedType,
  isLeafType,
  isListType,
  isNonNullType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type OperationTypeNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import {
  annotateValue,
  isGraphQLErrorLike,
  stampConcreteTypename,
} from '../../executeStitchPlan.js';

/**
 * Return type for `@resolveTo` hops that call `delegateToSchema` with a
 * transformed (public) field name. `getDelegationContext` looks up the field
 * on the raw transport schema unless `returnType` / `info.returnType` is set;
 * rename transforms expose public names (`writers`) that only exist on
 * `transformedSchema`. Prefer that, then fall back to the raw schema
 * (encapsulate/prefix stamps the transport name). Never use the gateway
 * field's type here — that skips remote type validation.
 */
export function resolveToHopReturnType(
  subschema: Subschema,
  operation: OperationTypeNode,
  fieldName: string,
): GraphQLOutputType | undefined {
  for (const schema of [subschema.transformedSchema, subschema.schema]) {
    if (schema == null) {
      continue;
    }
    const root = getDefinedRootType(schema, operation);
    const field = root.getFields()[fieldName];
    if (field != null) {
      return field.type;
    }
  }
  return undefined;
}

/**
 * Parse `@resolveTo(result:)` into path segments (`items[0]` / `items.0` →
 * `['items','0']`), matching plan-time wrapSelectionUnderResultPath.
 */
export function parseResolveToResultSegments(resultPath: string | undefined): string[] {
  if (resultPath == null || resultPath === '') {
    return [];
  }
  const out: string[] = [];
  for (const chunk of resultPath.split('.')) {
    if (!chunk.length) {
      continue;
    }
    const re = /([^[\]]+)|\[(\d+)\]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(chunk))) {
      out.push(m[1] ?? m[2]!);
    }
  }
  return out;
}

/**
 * Walk `@resolveTo(result:)` into a subgraph payload. List roots map the full
 * expression over each element (classic `generateValuesFromResults`); numeric
 * segments still index into arrays.
 */
export function extractResolveToResult(value: any, resultPath: string | undefined): any {
  const segments = parseResolveToResultSegments(resultPath);
  if (!segments.length) {
    return value;
  }
  return extractResolveToResultSegments(value, segments);
}

export function extractResolveToResultSegments(value: any, segments: string[]): any {
  if (!segments.length) {
    return value === undefined ? null : value;
  }
  if (value == null) {
    return null;
  }
  const [head, ...rest] = segments;
  const isIndex = /^\d+$/.test(head!);
  // List projection: map the remaining expression over each element unless the
  // next segment is an explicit numeric index into this array.
  if (Array.isArray(value) && !isIndex) {
    return value.map(item => extractResolveToResultSegments(item, segments));
  }
  if (value instanceof Error || isGraphQLErrorLike(value)) {
    return value;
  }
  if (typeof value !== 'object') {
    return null;
  }
  return extractResolveToResultSegments(value[head!], rest);
}

/**
 * Coerce a wire leaf extracted via `resultPath` (delegation parsed the wrapper
 * object only) into gateway-internal form before LOCAL_ROOT_LEAF marking.
 */
export function coerceProjectedResolveToLeaf(
  value: any,
  returnType: GraphQLOutputType | undefined,
): any {
  if (value == null || returnType == null) {
    return value;
  }
  let current: GraphQLOutputType = returnType;
  while (isNonNullType(current)) {
    current = current.ofType;
  }
  // `resultPath` can project a list of leaves (`[Status]` / `["READY"]`).
  // parseValue is per-item — recurse list wrappers before coercing named leaves.
  if (isListType(current)) {
    if (!Array.isArray(value)) {
      return value;
    }
    return value.map(item => coerceProjectedResolveToLeaf(item, current.ofType));
  }
  const named = getNamedType(current);
  if (!isLeafType(named)) {
    return value;
  }
  try {
    return named.parseValue(value);
  } catch {
    return value;
  }
}

/**
 * Prepare an extracted resolveToWrite value: annotate composites for later
 * entity hops. Leaves from `delegateToSchema` are already gateway-internal
 * (delegation completed parseValue); do not parse again.
 */
export function prepareResolveToWriteValue(
  value: any,
  returnType: GraphQLOutputType | undefined,
  subschema: Subschema,
  _schema?: GraphQLSchema,
): any {
  if (value == null || returnType == null) {
    if (value != null && typeof value === 'object') {
      return annotateValue(value, [], subschema);
    }
    return value;
  }
  if (isNonNullType(returnType)) {
    return prepareResolveToWriteValue(value, returnType.ofType, subschema, _schema);
  }
  if (isListType(returnType)) {
    if (!Array.isArray(value)) {
      return prepareResolveToWriteValue(value, returnType.ofType, subschema, _schema);
    }
    return value.map(item =>
      prepareResolveToWriteValue(item, returnType.ofType, subschema, _schema),
    );
  }
  if (isLeafType(getNamedType(returnType))) {
    return value;
  }
  const annotated = annotateValue(value, [], subschema);
  stampConcreteTypename(annotated, returnType);
  return annotated;
}
