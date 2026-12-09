import {
  getNamedType,
  getNullableType,
  isAbstractType,
  isInterfaceType,
  isListType,
  isObjectType,
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLOutputType,
  type GraphQLSchema,
  type SelectionNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { isLocalField } from '../../localFields.js';
import { isolateResolveToDepAgainstSelection, planFieldNodesByField } from '../resolveTo/deps.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { fieldNodeKey } from '../selection/fieldNodeKey.js';

export function findSubschemaByName(
  stitchingInfo: StitchingInfo,
  sourceName: string,
): Subschema | undefined {
  for (const sub of stitchingInfo.subschemaMap.values()) {
    if (sub.name === sourceName) {
      return sub;
    }
  }
  return undefined;
}

export function isGatewayListField(type: GraphQLOutputType | undefined): boolean {
  if (type == null) {
    return false;
  }
  return isListType(getNullableType(type));
}

/**
 * Isolate `@resolveTo(requiredSelectionSet:)` dependencies that conflict with
 * client-selected fields on the same subscription parent type (for example
 * client `profile(lang: "en")` vs dependency `profile(lang: "tr") { id }`),
 * so event hydration requests an aliased `__mesh_rss_*` field and
 * `planLocalFieldIsland` remaps `{root.profile.*}` onto that alias.
 */
export function isolateSubscriptionResolveToDeps(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  planCtx: PlanCtx,
  typeName: string,
  selections: readonly SelectionNode[],
  fragments: Record<string, FragmentDefinitionNode>,
): void {
  const type = schema.getType(typeName);
  if (!type || (!isObjectType(type) && !isAbstractType(type))) {
    return;
  }
  const fieldsByType = new Map<string, FieldNode[]>();
  const collect = (targetType: string, sels: readonly SelectionNode[]) => {
    for (const sel of sels) {
      if (sel.kind === Kind.FIELD) {
        let list = fieldsByType.get(targetType);
        if (!list) {
          list = [];
          fieldsByType.set(targetType, list);
        }
        list.push(sel);
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        collect(sel.typeCondition?.name.value ?? targetType, sel.selectionSet.selections);
      } else {
        const frag = fragments[sel.name.value];
        if (frag) {
          collect(frag.typeCondition.name.value, frag.selectionSet.selections);
        }
      }
    }
  };
  collect(typeName, selections);

  for (const [targetTypeName, ownFields] of fieldsByType) {
    const targetType = schema.getType(targetTypeName);
    if (!targetType || (!isObjectType(targetType) && !isInterfaceType(targetType))) {
      continue;
    }
    const clientFields: FieldNode[] = [...ownFields];
    for (const [otherName, otherFields] of fieldsByType) {
      if (otherName === targetTypeName) {
        continue;
      }
      const otherType = schema.getType(otherName);
      if (otherType && isAbstractType(otherType) && schema.isSubType(otherType, targetType)) {
        clientFields.push(...otherFields);
      }
    }
    const responseKeys = new Set(clientFields.map(f => f.alias?.value ?? f.name.value));
    const depsByField = planFieldNodesByField(stitchingInfo, planCtx)?.[targetTypeName];
    if (depsByField) {
      for (const clientField of ownFields) {
        if (!isLocalField(stitchingInfo.localFields, targetTypeName, clientField.name.value)) {
          continue;
        }
        const deps = depsByField[clientField.name.value];
        if (!deps?.length) {
          continue;
        }
        for (const dep of [...deps]) {
          const depKey = dep.alias?.value ?? dep.name.value;
          const conflict = clientFields.find(
            f =>
              (f.alias?.value ?? f.name.value) === depKey && fieldNodeKey(f) !== fieldNodeKey(dep),
          );
          if (conflict) {
            const isolated = isolateResolveToDepAgainstSelection(
              stitchingInfo,
              planCtx,
              targetTypeName,
              dep,
              responseKeys,
            );
            responseKeys.add(isolated.alias?.value ?? isolated.name.value);
          }
        }
      }
    }
    const schemaFields = targetType.getFields();
    // Group repeated selections at the same response key (e.g. `details {
    // profile(lang: "en") { bio } }` and `details { trSummary }`) so nested
    // conflict isolation sees every client selection on that child together.
    const nestedByResponseKey = new Map<
      string,
      { typeName: string; selections: SelectionNode[] }
    >();
    for (const clientField of ownFields) {
      if (!clientField.selectionSet) {
        continue;
      }
      const schemaField = schemaFields[clientField.name.value];
      if (!schemaField) {
        continue;
      }
      const rk = clientField.alias?.value ?? clientField.name.value;
      const existing = nestedByResponseKey.get(rk);
      if (existing) {
        existing.selections.push(...clientField.selectionSet.selections);
      } else {
        nestedByResponseKey.set(rk, {
          typeName: getNamedType(schemaField.type).name,
          selections: [...clientField.selectionSet.selections],
        });
      }
    }
    for (const entry of nestedByResponseKey.values()) {
      isolateSubscriptionResolveToDeps(
        schema,
        stitchingInfo,
        planCtx,
        entry.typeName,
        entry.selections,
        fragments,
      );
    }
  }
}
