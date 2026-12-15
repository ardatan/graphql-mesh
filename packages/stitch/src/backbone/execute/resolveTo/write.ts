import {
  getNamedType,
  isLeafType,
  isListType,
  isNonNullType,
  type GraphQLOutputType,
  type OperationTypeNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import {
  applyResolveToJsonSelection,
  isResolveToDottedResultSelection,
} from '../../plan/resolveTo/jsonSelection/index.js';
import { isGraphQLErrorLike } from '../errors.js';
import { annotateValue, stampConcreteTypename } from '../mergeResults.js';

/**
 * Return type for `@resolveTo` nodes that call `delegateToSchema` with a
 * transformed (public) field name. `getDelegationContext` looks up the field
 * on the raw transport schema unless `returnType` / `info.returnType` is set;
 * rename transforms expose public names (`writers`) that only exist on
 * `transformedSchema`. Prefer that, then fall back to the raw schema
 * (encapsulate/prefix stamps the transport name). Never use the gateway
 * field's type here — that skips remote type validation.
 */
export function resolveToNodeReturnType(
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
 * `['items','0']`), matching plan-time wrapSelectionUnderResultPath. Quoted
 * bracket keys follow lodash `get` / classic resolvers: `envelope['item']` and
 * `envelope["a.b"]` → `['envelope','item']` / `['envelope','a.b']`, and a
 * backslash escapes the next character inside quotes (`envelope["a\\"b"]` →
 * `['envelope','a"b']`). `preserveEmpty` keeps empty components like lodash
 * `toPath` (subscription `result` paths only).
 */
export function parseResolveToResultSegments(
  resultPath: string | undefined,
  options: { preserveEmpty?: boolean } = {},
): string[] {
  if (resultPath == null || resultPath === '') {
    return [];
  }
  const out: string[] = [];
  // lodash `toPath`: a leading dot, `..` and a trailing dot each yield an empty
  // component (`meta..item` -> `['meta', '', 'item']`).
  if (options.preserveEmpty && resultPath[0] === '.') {
    out.push('');
  }
  let ident = '';
  const flush = () => {
    if (ident.length) {
      out.push(ident);
      ident = '';
    }
  };
  for (let i = 0; i < resultPath.length; i++) {
    const ch = resultPath[i]!;
    if (ch === '.') {
      flush();
      if (options.preserveEmpty && (i + 1 === resultPath.length || resultPath[i + 1] === '.')) {
        out.push('');
      }
    } else if (ch === '[') {
      flush();
      const quote = resultPath[i + 1];
      if (quote === "'" || quote === '"') {
        // lodash `toPath`: a backslash escapes the next character (`\"` -> `"`).
        let key = '';
        let j = i + 2;
        let closed = false;
        for (; j < resultPath.length; j++) {
          const c = resultPath[j]!;
          if (c === '\\' && j + 1 < resultPath.length) {
            key += resultPath[++j]!;
          } else if (c === quote && resultPath[j + 1] === ']') {
            closed = true;
            break;
          } else {
            key += c;
          }
        }
        if (closed) {
          out.push(key);
          i = j + 1;
          continue;
        }
      }
      const end = resultPath.indexOf(']', i + 1);
      if (end === -1) {
        ident += resultPath.slice(i + 1);
        break;
      }
      const inner = resultPath.slice(i + 1, end).trim();
      if (inner.length) {
        out.push(inner);
      }
      i = end;
    } else if (ch !== ']') {
      ident += ch;
    }
  }
  flush();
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
 * entity nodes. Leaves from `delegateToSchema` are already gateway-internal
 * (delegation completed parseValue); do not parse again.
 */
export function prepareResolveToWriteValue(
  value: any,
  returnType: GraphQLOutputType | undefined,
  subschema: Subschema,
): any {
  if (value == null || returnType == null) {
    if (value != null && typeof value === 'object') {
      return annotateValue(value, [], subschema);
    }
    return value;
  }
  if (isNonNullType(returnType)) {
    return prepareResolveToWriteValue(value, returnType.ofType, subschema);
  }
  if (isListType(returnType)) {
    if (!Array.isArray(value)) {
      return prepareResolveToWriteValue(value, returnType.ofType, subschema);
    }
    return value.map(item => prepareResolveToWriteValue(item, returnType.ofType, subschema));
  }
  if (isLeafType(getNamedType(returnType))) {
    return value;
  }
  const annotated = annotateValue(value, [], subschema);
  stampConcreteTypename(annotated, returnType);
  return annotated;
}

/** Map delegation payload with JSONSelection or dotted `result` paths. */
export function extractResolveToResultFromSelection(
  value: unknown,
  resultSelection: string | undefined,
  resolverData: Record<string, any>,
): unknown {
  if (resultSelection == null || !resultSelection.trim()) {
    return value;
  }
  const sel = resultSelection.trim();
  if (isResolveToDottedResultSelection(sel)) {
    return extractResolveToResult(value, sel);
  }
  return applyResolveToJsonSelection(sel, resolverData, value);
}
