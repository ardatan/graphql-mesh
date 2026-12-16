import {
  getNamedType,
  isEnumType,
  isScalarType,
  type GraphQLOutputType,
} from 'graphql';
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
import { sanitizeNameForGraphQL } from '@graphql-mesh/utils';

const ROOT_TYPE_NAMES = new Set(['Query', 'Mutation', 'Subscription']);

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
    const gqlType = getNamedType(
      (current as { getType: () => GraphQLOutputType }).getType(),
    );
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

/**
 * Apollo Connectors reject direct self-refs (`User.friends: [User]`) and Mesh
 * `buildSelectionForType` omits those nests under the cycle/`visited` limit —
 * leaving Router with `CONNECTORS_UNRESOLVED_FIELD`.
 *
 * When that recursion limit would apply, rewrite the field to a **wrapper**
 * object that only carries scalar/enum leaves (same JSON shape, different
 * GraphQL type) so parent `@connect(selection:)` can map `friends { id name }`
 * without a selection cycle.
 *
 * Opt out with `connectSelection: { breakCycles: false }`.
 *
 * @returns number of fields rewritten
 */
export function breakDirectConnectCycles(schemaComposer: SchemaComposer): number {
  let rewritten = 0;
  // SchemaComposer.types also indexes by GraphQL type objects — only use string names.
  const objectTypeNames = [...schemaComposer.types.keys()].filter(
    (name): name is string =>
      typeof name === 'string' &&
      !ROOT_TYPE_NAMES.has(name) &&
      schemaComposer.isObjectType(name),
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

      const wrapperName = sanitizeNameForGraphQL(`${typeName}_${fieldName}`);
      let wrapper: ObjectTypeComposer;
      if (schemaComposer.isObjectType(wrapperName)) {
        wrapper = schemaComposer.getOTC(wrapperName);
      } else {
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
        wrapper = schemaComposer.createObjectTC({
          name: wrapperName,
          description:
            `Connect cycle wrapper for ${typeName}.${fieldName} ` +
            `(Apollo Direct circular reference / selection visited limit).`,
          fields: leafFields,
          extensions: {
            meshConnectCycleWrapper: true,
            meshConnectCycleOf: typeName,
            meshConnectCycleField: fieldName,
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
