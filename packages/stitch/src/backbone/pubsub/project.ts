import type { GraphQLOutputType, GraphQLSchema, SelectionSetNode } from 'graphql';
import { Kind } from 'graphql';
import { mergePreferIncoming } from './aliases.js';
import { unionEntityKeySelectionSet } from './entityMap.js';
import {
  materializeInjectedPubSubKeys,
  type MaterializeInjectedPubSubKeysOptions,
} from './materialize.js';

export function projectPubSubKeyStub(
  value: unknown,
  entityInfo: Record<string, SelectionSetNode> | undefined,
  keyAliasPrefix: string,
  typenameAlias: string,
  options?: MaterializeInjectedPubSubKeysOptions & { retainTypename?: boolean },
): unknown {
  if (value == null) {
    return value;
  }
  const materialized = materializeInjectedPubSubKeys(value, keyAliasPrefix, typenameAlias, {
    schema: options?.schema,
    outputType: options?.outputType,
  });
  const keySet = unionEntityKeySelectionSet(entityInfo);
  if (!keySet) {
    return omitTopLevelTypename(materialized);
  }
  const projected = projectSelectionSetLocal(materialized, keySet);
  // Abstract publishes need `__typename` on the stub (injected alias or runtime
  // typename). Concrete keyed stubs stay keys-only.
  if (
    options?.retainTypename &&
    projected &&
    typeof projected === 'object' &&
    !Array.isArray(projected)
  ) {
    const record = materialized as Record<string, unknown>;
    const fromAlias =
      value &&
      typeof value === 'object' &&
      typeof (value as Record<string, unknown>)[typenameAlias] === 'string'
        ? ((value as Record<string, unknown>)[typenameAlias] as string)
        : undefined;
    const typename =
      fromAlias ?? (typeof record.__typename === 'string' ? record.__typename : undefined);
    if (typename) {
      (projected as Record<string, unknown>).__typename = typename;
    }
  }
  return projected;
}

/** Drop a top-level gateway `__typename` from a full publish payload. */
function omitTopLevelTypename(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return value;
  }
  const { __typename: _ignored, ...rest } = value as Record<string, unknown>;
  return rest;
}

function projectSelectionSetLocal(data: unknown, selectionSet: SelectionSetNode): unknown {
  if (data == null) {
    return data;
  }
  if (Array.isArray(data)) {
    return data.map(entry => projectSelectionSetLocal(entry, selectionSet));
  }
  if (typeof data !== 'object') {
    return data;
  }
  const record = data as Record<string, unknown>;
  const projected: Record<string, unknown> = {};
  // Use runtime typename for inline-fragment matching only; do not copy it onto
  // key stubs unless the key selection set itself asks for `__typename`.
  const runtimeTypename =
    typeof record.__typename === 'string' ? (record.__typename as string) : undefined;
  for (const selection of selectionSet.selections) {
    if (selection.kind === Kind.FIELD) {
      const fieldName = selection.name.value;
      const responseKey = selection.alias?.value || selection.name.value;
      if (!Object.prototype.hasOwnProperty.call(record, responseKey)) {
        if (Object.prototype.hasOwnProperty.call(record, fieldName)) {
          const nextValue = selection.selectionSet
            ? projectSelectionSetLocal(record[fieldName], selection.selectionSet)
            : record[fieldName];
          projected[fieldName] =
            projected[fieldName] === undefined
              ? nextValue
              : mergePreferIncoming(projected[fieldName], nextValue);
        }
        continue;
      }
      const nextValue = selection.selectionSet
        ? projectSelectionSetLocal(record[responseKey], selection.selectionSet)
        : record[responseKey];
      projected[fieldName] =
        projected[fieldName] === undefined
          ? nextValue
          : mergePreferIncoming(projected[fieldName], nextValue);
    } else if (selection.kind === Kind.INLINE_FRAGMENT) {
      if (
        selection.typeCondition &&
        runtimeTypename != null &&
        runtimeTypename !== selection.typeCondition.name.value
      ) {
        continue;
      }
      const nested = projectSelectionSetLocal(record, selection.selectionSet);
      if (nested && typeof nested === 'object' && !Array.isArray(nested)) {
        for (const [k, v] of Object.entries(nested as Record<string, unknown>)) {
          projected[k] = projected[k] === undefined ? v : mergePreferIncoming(projected[k], v);
        }
      }
    }
  }
  return projected;
}
