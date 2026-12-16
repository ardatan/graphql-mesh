import { getNamedType, isEnumType, isScalarType, type GraphQLOutputType } from 'graphql';
import {
  EnumTypeComposer,
  ListComposer,
  NonNullComposer,
  ObjectTypeComposer,
  ScalarTypeComposer,
  ThunkComposer,
  type ObjectTypeComposerFieldConfig,
  type SchemaComposer,
} from 'graphql-compose';
import { inferEntityRefFromParentFkNames } from '@graphql-mesh/fusion-composition';
import { sanitizeNameForGraphQL } from '@graphql-mesh/utils';
import { getMeshEntityKeyFields, getMeshEntityRef, isMeshEntityType } from './entityRefs.js';

const ROOT_TYPE_NAMES = new Set(['Query', 'Mutation', 'Subscription']);

export const MESH_CONNECT_CYCLE_WRAPPER_EXT = 'meshConnectCycleWrapper';

const WRAPPER_EXT = {
  flag: MESH_CONNECT_CYCLE_WRAPPER_EXT,
  of: 'meshConnectCycleOf',
  field: 'meshConnectCycleField',
} as const;

/** True when this object was emitted as a Connect cycle leaf wrapper. */
export function isMeshConnectCycleWrapper(otc: ObjectTypeComposer): boolean {
  const ext = (otc.getExtensions() || {}) as Record<string, unknown>;
  return ext[WRAPPER_EXT.flag] === true;
}

/**
 * Peel Thunk / NonNull / List composers until a named TC (or raw value) remains.
 * Tracks List/NonNull layers for re-wrapping.
 */
function peelComposers(type: unknown): {
  named: unknown;
  layers: Array<'list' | 'nonNull'>;
} {
  const layers: Array<'list' | 'nonNull'> = [];
  let current: any = type;
  for (let i = 0; i < 32 && current != null; i++) {
    if (current instanceof ThunkComposer) {
      current =
        current.ofType !== undefined && current.ofType !== null
          ? current.ofType
          : current.getUnwrappedTC?.();
      continue;
    }
    if (current instanceof NonNullComposer) {
      layers.push('nonNull');
      current = current.ofType;
      continue;
    }
    if (current instanceof ListComposer) {
      layers.push('list');
      current = current.ofType;
      continue;
    }
    break;
  }
  return { named: current, layers };
}

function unwrapNamedObjectTC(type: unknown): ObjectTypeComposer | undefined {
  const { named } = peelComposers(type);
  return named instanceof ObjectTypeComposer ? named : undefined;
}

function resolveFieldType(field: ObjectTypeComposerFieldConfig<any, any>): unknown {
  const raw = field.type as unknown;
  return typeof raw === 'function' ? (raw as () => unknown)() : raw;
}

function isLeafOutputTC(type: unknown): boolean {
  const { named: current } = peelComposers(type);
  if (current == null) return false;
  // graphql-compose allows string type names (`'String'`, `'ID'`).
  if (typeof current === 'string') {
    return true;
  }
  if (current instanceof ScalarTypeComposer || current instanceof EnumTypeComposer) {
    return true;
  }
  if (
    current instanceof ObjectTypeComposer ||
    typeof (current as { getType?: unknown }).getType !== 'function'
  ) {
    return false;
  }
  try {
    const gqlType = getNamedType((current as { getType: () => GraphQLOutputType }).getType());
    return isScalarType(gqlType) || isEnumType(gqlType) || gqlType.name === 'Void';
  } catch {
    return false;
  }
}

/**
 * Copy NonNull / List wrappers from `original` onto `inner`.
 */
function copyListNullability(original: unknown, inner: ObjectTypeComposer): unknown {
  const { layers } = peelComposers(original);
  let out: any = inner;
  for (let i = layers.length - 1; i >= 0; i--) {
    out = layers[i] === 'list' ? out.getTypePlural() : out.getTypeNonNull();
  }
  return out;
}

function isOurWrapper(otc: ObjectTypeComposer, typeName: string, fieldName: string): boolean {
  const ext = (otc.getExtensions() || {}) as Record<string, unknown>;
  return (
    ext[WRAPPER_EXT.flag] === true &&
    ext[WRAPPER_EXT.of] === typeName &&
    ext[WRAPPER_EXT.field] === fieldName
  );
}

/** Allocate a name unused across all type kinds (mirrors getValidTypeName). */
function allocateWrapperName(
  schemaComposer: SchemaComposer,
  typeName: string,
  fieldName: string,
): string {
  const base = sanitizeNameForGraphQL(`${typeName}_${fieldName}`);
  if (!schemaComposer.has(base)) {
    return base;
  }
  if (schemaComposer.isObjectType(base)) {
    const existing = schemaComposer.getOTC(base);
    if (isOurWrapper(existing, typeName, fieldName)) {
      return base;
    }
  }
  let i = 2;
  while (schemaComposer.has(base + i)) {
    i++;
  }
  return base + i;
}

function implementsInterfaceWithField(otc: ObjectTypeComposer, fieldName: string): boolean {
  try {
    const ifaces = otc.getInterfaces?.() ?? [];
    for (const iface of ifaces) {
      const name =
        typeof iface === 'string'
          ? iface
          : typeof (iface as { getTypeName?: () => string }).getTypeName === 'function'
            ? (iface as { getTypeName: () => string }).getTypeName()
            : undefined;
      if (!name) continue;
      const sc = otc.schemaComposer;
      if (!sc.isInterfaceType(name)) continue;
      const itc = sc.getITC(name);
      if (itc.hasField(fieldName)) {
        return true;
      }
    }
  } catch {
    // If interface introspection fails, do not rewrite.
    return true;
  }
  return false;
}

function collectLeafFields(
  otc: ObjectTypeComposer,
): Record<string, ObjectTypeComposerFieldConfig<any, any>> {
  const leafFields: Record<string, ObjectTypeComposerFieldConfig<any, any>> = {};
  for (const leafName of otc.getFieldNames()) {
    if (leafName.startsWith('__')) continue;
    const leafField = otc.getField(leafName);
    const leafResolved = resolveFieldType(leafField);
    if (!isLeafOutputTC(leafResolved)) {
      continue;
    }
    leafFields[leafName] = {
      type: leafField.type as any,
      description: leafField.description,
      deprecationReason: leafField.deprecationReason,
      extensions: leafField.extensions,
      directives: leafField.directives,
    };
  }
  return leafFields;
}

/**
 * Entity-backed self-links emit a stub on the target type (which has the
 * by-key connector). Wrapping would retarget the stub at a wrapper with no
 * `@connect`, so skip explicit `meshEntityRef` and inferred FK stubs.
 */
function isEntityBackedSelfRef(
  otc: ObjectTypeComposer,
  typeName: string,
  fieldName: string,
  field: ObjectTypeComposerFieldConfig<any, any>,
): boolean {
  const extRef = (field.extensions as { meshEntityRef?: Record<string, string> } | undefined)
    ?.meshEntityRef;
  if (extRef && Object.keys(extRef).length) {
    return true;
  }
  if (getMeshEntityRef(typeName, fieldName)) {
    return true;
  }
  if (!isMeshEntityType(typeName)) {
    return false;
  }
  const keyFields = getMeshEntityKeyFields(typeName) || ['id'];
  const parentLeafNames = otc.getFieldNames().filter(name => {
    if (name.startsWith('__')) return false;
    return isLeafOutputTC(resolveFieldType(otc.getField(name)));
  });
  const inferred = inferEntityRefFromParentFkNames(parentLeafNames, fieldName, keyFields);
  return !!(inferred && Object.keys(inferred).length);
}

/**
 * Object-type closure reachable from `roots` (BFS over object field targets).
 */
export function collectObjectTypeClosure(
  schemaComposer: SchemaComposer,
  roots: Iterable<string>,
): Set<string> {
  const out = new Set<string>();
  const queue = [...roots];
  while (queue.length) {
    const name = queue.pop()!;
    if (!name || out.has(name) || ROOT_TYPE_NAMES.has(name) || !schemaComposer.isObjectType(name)) {
      continue;
    }
    out.add(name);
    const otc = schemaComposer.getOTC(name);
    for (const fieldName of otc.getFieldNames()) {
      if (fieldName.startsWith('__')) continue;
      const target = unwrapNamedObjectTC(resolveFieldType(otc.getField(fieldName)));
      if (!target) continue;
      const targetName = target.getTypeName();
      if (!out.has(targetName)) {
        queue.push(targetName);
      }
    }
  }
  return out;
}

export type BreakDirectConnectCyclesOptions = {
  /**
   * When set, only rewrite self-refs on these object types (e.g. types reached
   * from automatic Connect selection expand). PubSub-only / explicit-selection
   * graphs should omit those roots so their schema shape stays intact.
   */
  typeNames?: ReadonlySet<string>;
};

/**
 * Direct self-refs (`User.friends: [User]`) hit Mesh `buildSelectionForType`
 * cycle/`visited` omit — parent `@connect(selection:)` then has no nest for
 * that field.
 *
 * When that limit would apply, rewrite the field to a wrapper object that only
 * carries scalar/enum leaves (same JSON shape, different GraphQL type) so the
 * parent selection can map `friends { id name }` without a selection cycle.
 *
 * @returns number of fields rewritten
 */
export function breakDirectConnectCycles(
  schemaComposer: SchemaComposer,
  options?: BreakDirectConnectCyclesOptions,
): number {
  let rewritten = 0;
  // SchemaComposer.types also indexes by GraphQL type objects — only use string names.
  const objectTypeNames = [...schemaComposer.types.keys()].filter(
    (name): name is string =>
      typeof name === 'string' &&
      !ROOT_TYPE_NAMES.has(name) &&
      schemaComposer.isObjectType(name) &&
      (options?.typeNames == null || options.typeNames.has(name)),
  );

  for (const typeName of objectTypeNames) {
    const otc = schemaComposer.getOTC(typeName);
    for (const fieldName of otc.getFieldNames()) {
      if (fieldName.startsWith('__')) continue;
      const field = otc.getField(fieldName);
      const resolvedType = resolveFieldType(field);
      const targetOTC = unwrapNamedObjectTC(resolvedType);
      if (!targetOTC || targetOTC.getTypeName() !== typeName) {
        continue;
      }

      // Replacing with a non-implementing wrapper would break interface field contracts.
      if (implementsInterfaceWithField(otc, fieldName)) {
        continue;
      }

      // Entity stubs do not inline the target tree; wrapping would drop the connector.
      if (isEntityBackedSelfRef(otc, typeName, fieldName, field)) {
        continue;
      }

      const leafFields = collectLeafFields(otc);
      // Empty object types are invalid / dropped by graphql-compose — keep the self-ref.
      if (Object.keys(leafFields).length === 0) {
        continue;
      }

      const wrapperName = allocateWrapperName(schemaComposer, typeName, fieldName);
      let wrapper: ObjectTypeComposer;
      if (
        schemaComposer.isObjectType(wrapperName) &&
        isOurWrapper(schemaComposer.getOTC(wrapperName), typeName, fieldName)
      ) {
        wrapper = schemaComposer.getOTC(wrapperName);
      } else {
        wrapper = schemaComposer.createObjectTC({
          name: wrapperName,
          description: `Connect cycle wrapper for ${typeName}.${fieldName}.`,
          fields: leafFields,
          extensions: {
            [WRAPPER_EXT.flag]: true,
            [WRAPPER_EXT.of]: typeName,
            [WRAPPER_EXT.field]: fieldName,
          },
        });
      }

      const nextType = copyListNullability(resolvedType, wrapper);
      otc.setField(fieldName, {
        ...field,
        type: nextType as any,
        extensions: {
          ...((field.extensions as object) || {}),
          meshConnectCycleBroken: true,
        },
      });
      rewritten++;
    }
  }

  return rewritten;
}
