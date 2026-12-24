import type { GraphQLNamedType } from 'graphql';
import type {
  ProjectionCollectedField,
  ProjectionFieldTypeMeta,
} from '../plan/projection/types.js';
import {
  copyExternalObjectAnnotations as copyExternalObjectAnnotationsImport,
  isPlainObject as isPlainObjectImport,
} from './annotations.js';
import { pushProjectionError } from './errors.js';
import { resolveFunctionFieldValue } from './functionField.js';
import { projectLeafValue as projectLeafValueImport } from './leaf.js';
import {
  childResponsePath as childResponsePathImport,
  noteMissedNonNullField as noteMissedNonNullFieldImport,
  noteNeedsPathPass as noteNeedsPathPassImport,
  responsePathCacheKey,
} from './paths.js';
import { resolveConcreteObjectType as resolveConcreteObjectTypeImport } from './resolveRuntimeType.js';
import { projectAbstractObject } from './walkAbstract.js';
import type { ProjectionWalkCtx } from './walkContext.js';
import { projectObjectWithPlan as projectObjectWithPlanImport } from './walkObject.js';

const projectLeafValue = projectLeafValueImport;
const childResponsePath = childResponsePathImport;
const noteMissedNonNullField = noteMissedNonNullFieldImport;
const noteNeedsPathPass = noteNeedsPathPassImport;
const projectObjectWithPlan = projectObjectWithPlanImport;
const isPlainObject = isPlainObjectImport;
const resolveConcreteObjectType = resolveConcreteObjectTypeImport;
const copyExternalObjectAnnotations = copyExternalObjectAnnotationsImport;

function listItemTypeIsNullable(meta: ProjectionFieldTypeMeta, depth: number): boolean {
  if (depth >= meta.listItemNullable.length) {
    return true;
  }
  return meta.listItemNullable[depth]!;
}

/**
 * Project one field value using plan-time type metadata and nested plans.
 */
export function projectPlannedValue(
  ctx: ProjectionWalkCtx,
  field: ProjectionCollectedField,
  value: any,
  fromSubgraph: boolean | undefined,
  parent: Record<string, any> | undefined,
  responsePath: ReadonlyArray<string | number> | null,
  parentType?: GraphQLNamedType,
  listDepth = 0,
): any {
  if (value == null) {
    return value;
  }
  if (Array.isArray(value)) {
    // Always allocate list shells so a two-pass error re-project still sees
    // the original source items (in-place item writes would hide serialize
    // failures after the first pass nulled them).
    const out = new Array(value.length);
    for (let index = 0; index < value.length; index++) {
      const item = value[index];
      const itemPath = childResponsePath(ctx, responsePath, index);
      const itemNullable = listItemTypeIsNullable(field.meta, listDepth);
      if (item == null) {
        if (!itemNullable) {
          // [Item!]: null item nulls the whole list (keep nulls for [Item]).
          if (!ctx.trackPaths) {
            noteMissedNonNullField(ctx);
          }
          return null;
        }
        out[index] = item;
        continue;
      }
      try {
        const projected = projectPlannedValue(
          ctx,
          field,
          item,
          fromSubgraph,
          parent,
          itemPath,
          parentType,
          listDepth + 1,
        );
        if (projected == null && !itemNullable) {
          if (!ctx.trackPaths) {
            noteMissedNonNullField(ctx);
          }
          return null;
        }
        out[index] = projected;
      } catch (err) {
        if (!itemNullable) {
          if (!ctx.trackPaths) {
            noteMissedNonNullField(ctx);
          }
          throw err;
        }
        pushProjectionError(ctx, err, field.fieldNodes, itemPath);
        out[index] = null;
      }
    }
    return out;
  }

  let current = value;
  let subgraph = fromSubgraph;
  if (typeof current === 'function') {
    if (responsePath == null && !ctx.trackPaths) {
      // First pass skipped path arrays. Invoke the method only on the path pass
      // so info.path and the per-location cache key are both present.
      noteNeedsPathPass(ctx);
      return current;
    }
    const cacheKey = responsePathCacheKey(responsePath, field.responseKey);
    const cached = ctx.functionFieldCache.get(cacheKey);
    if (cached != null) {
      if (cached.ok === false) {
        if (!ctx.trackPaths) {
          noteMissedNonNullField(ctx);
        }
        throw cached.error;
      }
      current = cached.value;
    } else {
      try {
        current = resolveFunctionFieldValue(
          current,
          field.fieldNodes,
          field.meta.fieldConfig,
          ctx.variableValues,
          parent,
          ctx.contextValue,
          ctx.schema,
          responsePath,
        );
        ctx.functionFieldCache.set(cacheKey, { ok: true, value: current });
      } catch (err) {
        ctx.functionFieldCache.set(cacheKey, { ok: false, error: err });
        if (!ctx.trackPaths) {
          noteMissedNonNullField(ctx);
        }
        throw err;
      }
    }
    if (current == null) {
      return current;
    }
    subgraph = false;
  }

  if (field.meta.typeKind === 'leaf' || field.meta.typeKind === 'enum') {
    try {
      return projectLeafValue(field.meta, current, subgraph, field.fieldNodes, responsePath);
    } catch (err) {
      if (!ctx.trackPaths) {
        noteMissedNonNullField(ctx);
      }
      throw err;
    }
  }

  if (typeof current !== 'object') {
    return current;
  }

  // GraphQLError.toJSON() would otherwise turn an embedded field error into a
  // plain record, and graphql-js would complete it as the object type.
  if (current instanceof Error) {
    throw current;
  }

  if (!isPlainObject(current) && !Array.isArray(current)) {
    if (current instanceof Date) {
      return current.toISOString();
    }
    if (typeof (current as any).toJSON === 'function') {
      try {
        return (current as any).toJSON();
      } catch {
        /* fall through */
      }
    }
    return current;
  }

  if (!field.childrenByType && !field.abstractChildren) {
    const { __typename: _t, ...rest } = current as Record<string, any>;
    if (Object.keys(rest).length) {
      if (!ctx.wireMode) {
        copyExternalObjectAnnotations(current, rest);
      }
      return rest;
    }
    return current;
  }

  const objectType = resolveConcreteObjectType(
    ctx,
    field.meta,
    current,
    field.fieldNodes,
    responsePath,
    parentType,
    field.meta.outputType,
  );
  if (objectType === null) {
    return null;
  }

  if (
    !objectType &&
    (field.meta.typeKind === 'interface' || field.meta.typeKind === 'union') &&
    field.abstractChildren
  ) {
    return projectAbstractObject(ctx, field, current, responsePath);
  }

  if (!objectType) {
    const { __typename: _t, ...rest } = current as Record<string, any>;
    if (!ctx.wireMode) {
      copyExternalObjectAnnotations(current, rest);
    }
    return rest;
  }

  const childPlan = field.childrenByType?.[objectType.name];
  if (!childPlan) {
    const { __typename: _t, ...rest } = current as Record<string, any>;
    if (!ctx.wireMode) {
      copyExternalObjectAnnotations(current, rest);
    }
    return rest;
  }

  return projectObjectWithPlan(
    ctx,
    childPlan,
    current,
    responsePath,
    objectType,
    field.meta.typeKind === 'interface' || field.meta.typeKind === 'union' ? field.meta : undefined,
    // Nested composites inherit wire/subgraph provenance from the parent field
    // so skipDeep annotateValue need not stamp every nested object.
    Boolean(subgraph),
  );
}
