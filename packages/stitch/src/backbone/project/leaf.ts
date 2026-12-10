import {
  GraphQLError,
  isEnumType,
  isLeafType,
  isListType,
  isNonNullType,
  type FieldNode,
  type GraphQLOutputType,
} from 'graphql';
import type { ProjectionFieldTypeMeta } from '../plan/projection/types.js';
import { stripExternalAnnotationsForClient } from './annotations.js';

/**
 * Serialize a gateway-internal leaf (or list of leaves) for publish. Honors
 * non-null wrappers: null / serialize failures propagate to the nearest
 * nullable boundary. Nullable list items become null without failing the list.
 */
export function serializeGatewayInternalLeaf(
  outputType: GraphQLOutputType,
  value: unknown,
): unknown {
  if (isNonNullType(outputType)) {
    const completed = serializeGatewayInternalLeaf(outputType.ofType, value);
    if (completed == null) {
      throw new TypeError('Cannot return null for non-nullable publish leaf');
    }
    return completed;
  }
  if (value == null) {
    return value;
  }
  if (isListType(outputType)) {
    if (!Array.isArray(value)) {
      return value;
    }
    return value.map(item => {
      try {
        return serializeGatewayInternalLeaf(outputType.ofType, item);
      } catch (err) {
        if (isNonNullType(outputType.ofType)) {
          throw err;
        }
        return null;
      }
    });
  }
  if (isLeafType(outputType)) {
    return outputType.serialize(value);
  }
  return value;
}

/** Project a leaf/enum value using plan-time type metadata. */
export function projectLeafValue(
  meta: ProjectionFieldTypeMeta,
  value: any,
  fromSubgraph: boolean | undefined,
  fieldNodes: readonly FieldNode[],
  responsePath: ReadonlyArray<string | number> | null,
): any {
  const leafType = meta.leafType;
  if (leafType == null) {
    return value;
  }
  if (meta.typeKind === 'enum' && isEnumType(leafType)) {
    if (fromSubgraph && typeof value === 'string') {
      return leafType.getValue(value) ? value : null;
    }
    try {
      return leafType.serialize(value);
    } catch {
      return null;
    }
  }
  // Subgraph JSON is already wire-format for primitives. Local custom
  // scalars (e.g. EpochMillis number → ISO) must serialize for direct
  // executor clients; builtins remain identity via serialize.
  if (fromSubgraph) {
    if (typeof value === 'string' || typeof value === 'boolean') {
      return value;
    }
    if (typeof value === 'number' && leafType.name !== 'ID') {
      return value;
    }
  }
  try {
    return stripExternalAnnotationsForClient(leafType.serialize(value));
  } catch (err) {
    if (!fromSubgraph) {
      throw new GraphQLError(err instanceof Error ? err.message : String(err), {
        nodes: fieldNodes,
        path: responsePath?.length ? [...responsePath] : undefined,
        originalError: err instanceof Error ? err : undefined,
      });
    }
    if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      return value;
    }
    return null;
  }
}
