import {
  isObjectType as isObjectTypeImport,
  isTypeSubTypeOf as isTypeSubTypeOfImport,
  type GraphQLSchema,
} from 'graphql';
import { STITCH_KEY_VALUES } from '../stitchKeyAlias.js';
import type { StitchKeyInject } from '../types.js';

// Capture live ESM bindings once (vitest export-getter tax).
const isObjectType = isObjectTypeImport;
const isTypeSubTypeOf = isTypeSubTypeOfImport;

function fragmentApplies(
  schema: GraphQLSchema | undefined,
  typeCondition: string | undefined,
  obj: Record<string, any>,
): boolean {
  if (typeCondition == null || schema == null) {
    return true;
  }
  const runtimeName = obj.__typename;
  if (typeof runtimeName !== 'string' || runtimeName === typeCondition) {
    return true;
  }
  const runtime = schema.getType(runtimeName);
  const condition = schema.getType(typeCondition);
  return (
    runtime != null &&
    condition != null &&
    isObjectType(runtime) &&
    isTypeSubTypeOf(schema, runtime, condition)
  );
}

function keyMapOf(obj: Record<string | symbol, any>): Record<string, unknown> {
  const existing = obj[STITCH_KEY_VALUES] as Record<string, unknown> | undefined;
  if (existing != null) {
    return existing;
  }
  const created: Record<string, unknown> = Object.create(null);
  Object.defineProperty(obj, STITCH_KEY_VALUES, {
    value: created,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return created;
}

export function stampStitchKeysFromSelection(
  value: unknown,
  execution: readonly StitchKeyInject[] | undefined,
  schema?: GraphQLSchema,
): void {
  if (value == null || execution == null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      stampStitchKeysFromSelection(item, execution, schema);
    }
    return;
  }
  if (typeof value !== 'object') {
    return;
  }
  const obj = value as Record<string | symbol, any>;
  for (const node of execution) {
    if (node.children && node.responseKey === '' && node.fieldName === '') {
      if (!fragmentApplies(schema, node.typeCondition, obj as Record<string, any>)) {
        continue;
      }
      stampStitchKeysFromSelection(obj, node.children, schema);
      continue;
    }
    if (node.inject && !node.scoped && node.responseKey in obj) {
      keyMapOf(obj)[node.fieldName] = obj[node.responseKey];
    }
    if (node.children != null && obj[node.responseKey] != null) {
      stampStitchKeysFromSelection(obj[node.responseKey], node.children, schema);
    }
  }
}
