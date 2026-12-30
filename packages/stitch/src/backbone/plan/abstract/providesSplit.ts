import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  Kind,
  type FieldNode,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { forEachProvidedField, providesSelectionKey } from '../provides.js';
import { fieldFetchableOnSubschema } from '../providesAndAvailability.js';
import { planFieldNodesByField } from '../resolveTo/deps.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { selectionSetOf } from '../selection/setBasics.js';
import { concretesOnSubschema } from './expandHelpers.js';

/** What `@provides` covers below one of the types that a field is split for. */
type Coverage = Map<string, FieldNode[]>;

function coverageOf(
  provided: SelectionSetNode | undefined,
  typeName: string,
  schema: GraphQLSchema,
): Coverage {
  const coverage: Coverage = new Map();
  if (provided) {
    forEachProvidedField(provided, typeName, schema, field => {
      const fields = coverage.get(field.name.value);
      if (fields) {
        fields.push(field);
      } else {
        coverage.set(field.name.value, [field]);
      }
    });
  }
  return coverage;
}

function below(coverage: Coverage, fieldName: string): SelectionSetNode | undefined {
  const sets = (coverage.get(fieldName) ?? []).flatMap(field =>
    field.selectionSet ? [field.selectionSet] : [],
  );
  if (sets.length <= 1) {
    return sets[0];
  }
  return selectionSetOf(sets.flatMap(set => set.selections));
}

/**
 * Returns whether planning `field` with the `@provides` of each of `typeNames`
 * can give different results. A difference in `@provides` does not matter when
 * the selection does not use it, or when the subgraph has the field anyway.
 */
export function providesSplitMatters(
  subschema: Subschema,
  typeNames: readonly string[],
  field: FieldNode,
  provided: SelectionSetNode,
  planCtx: PlanCtx,
): boolean {
  const schema = planCtx.schema;
  const stitchingInfo = planCtx.stitchingInfo;
  if (!schema || !stitchingInfo) {
    return true;
  }
  const deps = planFieldNodesByField(planCtx);
  const allEqual = (sets: readonly (SelectionSetNode | undefined)[]) => {
    const first = providesSelectionKey(sets[0], schema);
    return sets.every(other => providesSelectionKey(other, schema) === first);
  };

  const fieldOf = (typeName: string, fieldName: string) => {
    const type =
      subschema.transformedSchema.getType(typeName) ?? subschema.schema.getType(typeName);
    const gateway = schema.getType(typeName);
    const local =
      isObjectType(type) || isInterfaceType(type) ? type.getFields()[fieldName] : undefined;
    return (
      local ??
      (isObjectType(gateway) || isInterfaceType(gateway)
        ? gateway.getFields()[fieldName]
        : undefined)
    );
  };

  /** Whether `coverage` changes if `fieldName` or one of its dependencies is fetched. */
  const affects = (typeName: string, fieldName: string, coverages: readonly Coverage[]) => {
    const fieldDeps = deps?.[typeName]?.[fieldName] ?? [];
    if (
      fieldDeps.some(dep => dep.selectionSet) &&
      !fieldFetchableOnSubschema(stitchingInfo, subschema, typeName, fieldName)
    ) {
      return true;
    }
    const names = [fieldName, ...fieldDeps.map(d => d.name.value)];
    return names.some(name => {
      const count = coverages.filter(coverage => coverage.has(name)).length;
      return (
        count > 0 &&
        count < coverages.length &&
        !fieldFetchableOnSubschema(stitchingInfo, subschema, typeName, name)
      );
    });
  };

  const objectTypes = (typeName: string): string[] => {
    const type = schema.getType(typeName);
    if (isAbstractType(type)) {
      const local = concretesOnSubschema(subschema, typeName, schema).map(({ name }) => name);
      return local.length ? local : [typeName];
    }
    return [typeName];
  };

  const selectionsMatter = (
    typeName: string,
    selections: readonly SelectionNode[],
    variants: readonly (SelectionSetNode | undefined)[],
  ): boolean => {
    if (allEqual(variants)) {
      return false;
    }
    const types = objectTypes(typeName);
    const coverages = types.map(type => variants.map(variant => coverageOf(variant, type, schema)));
    for (const selection of selections) {
      if (selection.kind === Kind.INLINE_FRAGMENT) {
        const condition = selection.typeCondition?.name.value ?? typeName;
        if (selectionsMatter(condition, selection.selectionSet.selections, variants)) {
          return true;
        }
        continue;
      }
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = planCtx.fragments[selection.name.value];
        if (
          fragment &&
          selectionsMatter(
            fragment.typeCondition.name.value,
            fragment.selectionSet.selections,
            variants,
          )
        ) {
          return true;
        }
        continue;
      }
      const name = selection.name.value;
      let checked: { returnName: string; nested: (SelectionSetNode | undefined)[] } | undefined;
      for (let i = 0; i < types.length; i++) {
        const type = types[i]!;
        const coverage = coverages[i]!;
        if (affects(type, name, coverage)) {
          return true;
        }
        if (selection.selectionSet) {
          const nested = coverage.map(c => below(c, name));
          if (allEqual(nested)) {
            continue;
          }
          const def = fieldOf(type, name);
          if (!def) {
            return true;
          }
          const returnName = getNamedType(def.type).name;
          if (
            checked?.returnName === returnName &&
            checked.nested.every((set, j) => set === nested[j])
          ) {
            continue;
          }
          checked = { returnName, nested };
          if (selectionsMatter(returnName, selection.selectionSet.selections, nested)) {
            return true;
          }
        }
      }
    }
    return false;
  };

  const name = field.name.value;
  const coverages = typeNames.map(typeName => coverageOf(provided, typeName, schema));
  if (
    typeNames.some(
      typeName =>
        affects(typeName, name, coverages) ||
        stitchingInfo.mergedTypes[typeName]?.providedSelectionsByField?.get(subschema)?.[name] !=
          null,
    )
  ) {
    return true;
  }
  if (!field.selectionSet) {
    return false;
  }
  const nested = coverages.map(coverage => below(coverage, name));
  if (allEqual(nested)) {
    return false;
  }
  const returns = new Set(
    typeNames.map(typeName => {
      const def = fieldOf(typeName, name);
      return def ? getNamedType(def.type).name : undefined;
    }),
  );
  const [returnName] = returns;
  if (returns.size !== 1 || returnName == null) {
    return true;
  }
  return selectionsMatter(returnName, field.selectionSet.selections, nested);
}
