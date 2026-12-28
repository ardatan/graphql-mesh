import { getNamedType, isInterfaceType, isLeafType, isObjectType } from 'graphql';
import { collectProjectionFields } from '../../plan/projection/collect.js';
import type {
  ProjectionCollectedField,
  ProjectionObjectPlan,
} from '../../plan/projection/types.js';
import type { BackboneExecutionContext } from '../../types.js';
import { fragmentApplies } from '../leafKeys.js';
import { readRuntimeTypename } from '../runtimeTypename.js';

export type ResponsePath = ReadonlyArray<string | number>;

/** One object on an error path, with the fields that the client selected on it. */
export type ClientObject = {
  value: Record<string, any>;
  path: ResponsePath;
  fields: ReadonlyMap<string, ProjectionCollectedField>;
};

export type LocatedPath = {
  /** Every object on the path, from the root down. */
  objects: ClientObject[];
  /** How many leading segments the client selected. */
  selectedLength: number;
  /** Length of the part of the path that ends at the first null. */
  nullLength: number | undefined;
};

/** Value of a selected field, read the same way as the projection reads it. */
export function readClientField(
  object: Record<string, any>,
  field: ProjectionCollectedField,
): unknown {
  return Object.hasOwn(object, field.responseKey)
    ? object[field.responseKey]
    : object[field.fieldName];
}

/**
 * Whether a path below the field names a place inside a scalar value, which a
 * resolver can do. The path can also belong to an object that Mesh loads under
 * the same name, as in `{ size: title }` when `size { height }` is a key.
 */
function isInsideScalar(
  ctx: BackboneExecutionContext,
  parent: Record<string, any> | undefined,
  field: ProjectionCollectedField,
): boolean {
  if (field.childrenByType != null || field.abstractChildren != null) {
    return false;
  }
  const type = ctx.schema.getType(readRuntimeTypename(parent ?? {}) ?? '');
  const sameName =
    isObjectType(type) || isInterfaceType(type) ? type.getFields()[field.responseKey] : undefined;
  return sameName == null || isLeafType(getNamedType(sameName.type));
}

function plansBelow(field: ProjectionCollectedField, value: unknown): ProjectionObjectPlan[] {
  const byType = field.childrenByType ?? {};
  const typeName =
    value != null && typeof value === 'object'
      ? readRuntimeTypename(value as Record<string, unknown>)
      : undefined;
  if (typeName != null && byType[typeName] != null) {
    return [byType[typeName]];
  }
  // The runtime type is unknown, so any possible type can own the next field.
  const plans = Object.values(byType);
  return field.abstractChildren ? [...plans, field.abstractChildren] : plans;
}

function fieldsOf(
  ctx: BackboneExecutionContext,
  plans: readonly ProjectionObjectPlan[],
  value: unknown,
): ReadonlyMap<string, ProjectionCollectedField> {
  const typeName =
    value != null && typeof value === 'object'
      ? readRuntimeTypename(value as Record<string, unknown>)
      : undefined;
  const fields = new Map<string, ProjectionCollectedField>();
  for (const plan of plans) {
    const collected = collectProjectionFields(
      plan,
      ctx.variableValues,
      ctx.variableCoercers,
      plan.objectType == null
        ? condition => fragmentApplies(ctx.schema, typeName, condition)
        : undefined,
    );
    for (const field of collected) {
      if (!fields.has(field.responseKey)) {
        fields.set(field.responseKey, field);
      }
    }
  }
  return fields;
}

/** Follow an error path through the response and the client's selection. */
export function locatePath(
  ctx: BackboneExecutionContext,
  root: ProjectionObjectPlan,
  data: Record<string, any>,
  path: ResponsePath,
): LocatedPath {
  const objects: ClientObject[] = [];
  let value: any = data;
  let nullLength: number | undefined;
  let plans: ProjectionObjectPlan[] | undefined = [root];
  let field: ProjectionCollectedField | undefined;
  let selectedLength = path.length;
  for (let i = 0; i < path.length; i++) {
    const segment = path[i]!;
    if (typeof segment === 'number') {
      value = value?.[segment];
    } else {
      if (field != null && isInsideScalar(ctx, objects.at(-1)?.value, field)) {
        break;
      }
      plans ??= plansBelow(field!, value);
      const fields = fieldsOf(ctx, plans, value);
      if (value != null && typeof value === 'object') {
        objects.push({ value, path: path.slice(0, i), fields });
      }
      field = fields.get(segment);
      if (field == null) {
        selectedLength = i;
        break;
      }
      plans = undefined;
      value = value == null ? undefined : readClientField(value, field);
    }
    if (value == null) {
      nullLength ??= i + 1;
    }
  }
  return { objects, selectedLength, nullLength };
}
