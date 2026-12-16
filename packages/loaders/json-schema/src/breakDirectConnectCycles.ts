import { getNamedType, isEnumType, isScalarType, type GraphQLOutputType } from 'graphql';
import {
  EnumTypeComposer,
  InterfaceTypeComposer,
  ListComposer,
  NonNullComposer,
  ObjectTypeComposer,
  ScalarTypeComposer,
  ThunkComposer,
  UnionTypeComposer,
  type ObjectTypeComposerFieldConfig,
  type SchemaComposer,
} from 'graphql-compose';
import { inferEntityRefFromParentFkNames } from '@graphql-mesh/fusion-composition';
import { sanitizeNameForGraphQL } from '@graphql-mesh/utils';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import { MeshConnectCycleWrapperDirective } from './directives.js';
import { getMeshEntityKeyFields, getMeshEntityRef, isMeshEntityType } from './entityRefs.js';

const ROOT_TYPE_NAMES = new Set(['Query', 'Mutation', 'Subscription']);

export const MESH_CONNECT_CYCLE_WRAPPER_EXT = 'meshConnectCycleWrapper';
/** Source object type name this wrapper was emitted for (`User` for `User_friends`). */
export const MESH_CONNECT_CYCLE_OF_EXT = 'meshConnectCycleOf';
/** Printable directive name (same as MESH_CONNECT_CYCLE_WRAPPER_EXT). */
export const MESH_CONNECT_CYCLE_WRAPPER_DIRECTIVE = MeshConnectCycleWrapperDirective.name;

const WRAPPER_EXT = {
  flag: MESH_CONNECT_CYCLE_WRAPPER_EXT,
  of: MESH_CONNECT_CYCLE_OF_EXT,
  field: 'meshConnectCycleField',
} as const;

function ensureCycleWrapperDirective(schemaComposer: SchemaComposer): void {
  if (schemaComposer.hasDirective(MESH_CONNECT_CYCLE_WRAPPER_DIRECTIVE)) {
    return;
  }
  schemaComposer.addDirective(MeshConnectCycleWrapperDirective);
}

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

/** Object or interface TC (or name resolved via `schemaComposer`). */
function unwrapNamedCompositeTC(
  schemaComposer: SchemaComposer,
  type: unknown,
): ObjectTypeComposer | InterfaceTypeComposer | undefined {
  const { named } = peelComposers(type);
  if (typeof named === 'string') {
    if (schemaComposer.isObjectType(named)) {
      return schemaComposer.getOTC(named);
    }
    if (schemaComposer.isInterfaceType(named)) {
      return schemaComposer.getIFTC(named);
    }
    return undefined;
  }
  if (named instanceof ObjectTypeComposer || named instanceof InterfaceTypeComposer) {
    return named;
  }
  return undefined;
}

/** True when selection emit expands this union (single-member, status, or discriminator). */
function isExpandableUnionTC(utc: UnionTypeComposer): boolean {
  const gqlUnion = utc.getType();
  const members = gqlUnion.getTypes();
  if (members.length <= 1) {
    return true;
  }
  // Prefer composer extensions: GraphQL type extensions may lag until rebuild.
  const utcDirs = (
    (utc.getExtensions() || {}) as unknown as { directives?: Record<string, unknown[]> }
  ).directives;
  if (utcDirs?.statusCodeTypeName?.length) {
    return true;
  }
  const utcDisc = utcDirs?.discriminator as
    Array<{ field?: string; mapping?: unknown[] }> | undefined;
  if (utcDisc?.[0]?.field && utcDisc[0]?.mapping?.length) {
    return true;
  }
  const dirs = getDirectiveExtensions(gqlUnion as any);
  if (dirs?.statusCodeTypeName?.length) {
    return true;
  }
  const discExt = dirs?.discriminator as Array<{ field?: string; mapping?: unknown[] }> | undefined;
  if (discExt?.[0]?.field && discExt[0]?.mapping?.length) {
    return true;
  }
  const fromAst = gqlUnion.astNode?.directives?.find(d => d.name.value === 'discriminator');
  if (fromAst) {
    const hasField = fromAst.arguments?.some(a => a.name.value === 'field');
    const hasMapping = fromAst.arguments?.some(a => a.name.value === 'mapping');
    if (hasField && hasMapping) {
      return true;
    }
  }
  return false;
}

function unwrapNamedUnionTC(
  schemaComposer: SchemaComposer,
  type: unknown,
): UnionTypeComposer | undefined {
  const { named } = peelComposers(type);
  if (typeof named === 'string') {
    return schemaComposer.isUnionType(named) ? schemaComposer.getUTC(named) : undefined;
  }
  return named instanceof UnionTypeComposer ? named : undefined;
}

function enqueueCompositeTarget(
  schemaComposer: SchemaComposer,
  fieldType: unknown,
  queue: string[],
  seen: Set<string>,
): void {
  const utc = unwrapNamedUnionTC(schemaComposer, fieldType);
  if (utc) {
    // Same rules as automatic Connect roots: expand mapped unions only.
    if (!isExpandableUnionTC(utc)) {
      return;
    }
    for (const member of utc.getType().getTypes()) {
      if (!seen.has(member.name)) {
        queue.push(member.name);
      }
    }
    return;
  }
  const target = unwrapNamedCompositeTC(schemaComposer, fieldType);
  if (!target) return;
  const targetName = target.getTypeName();
  if (!seen.has(targetName)) {
    queue.push(targetName);
  }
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
      const itc = sc.getIFTC(name);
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
 * Object-type closure reachable from `roots` (BFS over object/interface field
 * targets and expandable nested unions). Interface roots are traversed so
 * shared fields (e.g. `Asset.owner: User`) pull reachable objects into rewrite
 * scope; mapped unions (status/discriminator/single-member) enqueue members.
 * Only object names are returned (rewrite applies to objects;
 * interface-contract fields stay skipped).
 */
export function collectObjectTypeClosure(
  schemaComposer: SchemaComposer,
  roots: Iterable<string>,
): Set<string> {
  const out = new Set<string>();
  const seen = new Set<string>();
  const queue = [...roots];
  while (queue.length) {
    const name = queue.pop()!;
    if (!name || seen.has(name) || ROOT_TYPE_NAMES.has(name)) {
      continue;
    }
    if (schemaComposer.isObjectType(name)) {
      seen.add(name);
      out.add(name);
      const otc = schemaComposer.getOTC(name);
      for (const fieldName of otc.getFieldNames()) {
        if (fieldName.startsWith('__')) continue;
        enqueueCompositeTarget(
          schemaComposer,
          resolveFieldType(otc.getField(fieldName)),
          queue,
          seen,
        );
      }
      continue;
    }
    if (schemaComposer.isInterfaceType(name)) {
      seen.add(name);
      const itc = schemaComposer.getIFTC(name);
      for (const fieldName of itc.getFieldNames()) {
        if (fieldName.startsWith('__')) continue;
        enqueueCompositeTarget(
          schemaComposer,
          resolveFieldType(itc.getField(fieldName) as ObjectTypeComposerFieldConfig<any, any>),
          queue,
          seen,
        );
      }
      // Selection may flatten implementor-only fields; include those objects too.
      for (const typeName of schemaComposer.types.keys()) {
        if (typeof typeName !== 'string' || !schemaComposer.isObjectType(typeName)) {
          continue;
        }
        if (seen.has(typeName)) continue;
        const otc = schemaComposer.getOTC(typeName);
        const ifaces = otc.getInterfaces?.() ?? [];
        for (const iface of ifaces) {
          const ifaceName =
            typeof iface === 'string'
              ? iface
              : typeof (iface as { getTypeName?: () => string }).getTypeName === 'function'
                ? (iface as { getTypeName: () => string }).getTypeName()
                : undefined;
          if (ifaceName === name) {
            queue.push(typeName);
            break;
          }
        }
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
        ensureCycleWrapperDirective(schemaComposer);
        wrapper = schemaComposer.createObjectTC({
          name: wrapperName,
          description: `Connect cycle wrapper for ${typeName}.${fieldName}.`,
          fields: leafFields,
          // graphql-compose types `directives` as AST nodes; Mesh stamps a bag for print/reload.
          extensions: {
            [WRAPPER_EXT.flag]: true,
            [WRAPPER_EXT.of]: typeName,
            [WRAPPER_EXT.field]: fieldName,
            directives: {
              [MESH_CONNECT_CYCLE_WRAPPER_DIRECTIVE]: [{ of: typeName, field: fieldName }],
            },
          } as any,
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
