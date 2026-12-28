import { Kind, type GraphQLSchema, type SelectionNode } from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import type { BatchedMergeEntry } from '../../../mergeEntry.js';
import { selectionIdentity } from '../fetchKeys.js';
import { requiresDepsForField } from '../requiresMore.js';
import { collectReusedNameUses } from '../reusedResponseNames.js';
import { NonNullSharing, possibleTypeNames, type EntitySelection } from './nonNull.js';

type EntityList = {
  entry: BatchedMergeEntry;
  needs: Map<string, string>;
  members: EntitySelection[];
};

function sameMergeField(a: BatchedMergeEntry, b: BatchedMergeEntry): boolean {
  return a.fieldName === b.fieldName && a.valuesFromResults === b.valuesFromResults;
}

/**
 * Pick an entity list for each batch member. Every inline fragment in a list
 * runs for every entity of its type in that list, and its values are written to
 * all of them. Members may share a list only when all of these hold:
 * - They use the same merge field.
 * - They load the same `@requires` inputs. Otherwise a field runs for an entity
 *   that has no value for its input.
 * - They select the same non-null fields under the same `@skip` and `@include`
 *   conditions. A non-null field that fails nulls an entity that did not select it.
 * - They select reused response names the same way. Otherwise the value that one
 *   place asked for replaces the value of another place.
 *
 * Returns one list index per member, or undefined when one list is enough.
 */
export function assignEntityLists(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo | undefined,
  subschema: Subschema,
  members: readonly EntitySelection[],
  entries: readonly BatchedMergeEntry[],
  reusedResponseNames: ReadonlySet<string>,
): number[] | undefined {
  if (members.length < 2) {
    return undefined;
  }

  const inputsByField = new Map<string, readonly string[]>();
  const inputsOf = (typeName: string, fieldName: string): readonly string[] => {
    if (stitchingInfo == null) {
      return [];
    }
    const key = `${typeName}.${fieldName}`;
    let inputs = inputsByField.get(key);
    if (inputs == null) {
      inputs = requiresDepsForField(stitchingInfo, subschema, typeName, fieldName)
        .filter(dep => dep.name.value !== '__typename')
        .map(selectionIdentity);
      inputsByField.set(key, inputs);
    }
    return inputs;
  };

  const collectNeeds = (
    selections: readonly SelectionNode[],
    typeName: string,
    needsByType: Map<string, Set<string>>,
  ) => {
    const possible = possibleTypeNames(schema, typeName);
    for (const selection of selections) {
      if (selection.kind === Kind.FIELD) {
        const own = inputsOf(typeName, selection.name.value);
        const reusedNameUses = new Set<string>();
        if (reusedResponseNames.size) {
          collectReusedNameUses(schema, typeName, [selection], reusedResponseNames, reusedNameUses);
        }
        for (const name of possible) {
          const needs = needsByType.get(name);
          if (needs == null) {
            continue;
          }
          const inputs =
            name === typeName ? own : [...own, ...inputsOf(name, selection.name.value)];
          for (const input of inputs) {
            needs.add(input);
          }
          for (const use of reusedNameUses) {
            needs.add(use);
          }
        }
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        collectNeeds(
          selection.selectionSet.selections,
          selection.typeCondition?.name.value ?? typeName,
          needsByType,
        );
      }
    }
  };

  const sharing = stitchingInfo && new NonNullSharing(schema, stitchingInfo, subschema);
  const lists: EntityList[] = [];
  const assigned = members.map((member, memberIndex) => {
    const entry = entries[memberIndex]!;
    const needsByType = new Map<string, Set<string>>();
    for (const name of possibleTypeNames(schema, member.entityTypeName)) {
      needsByType.set(name, new Set());
    }
    collectNeeds(member.selectionSet.selections, member.entityTypeName, needsByType);
    const needKeys = [...needsByType].map(
      ([name, needs]) => [name, [...needs].sort().join('\0')] as const,
    );
    let index = lists.findIndex(
      list =>
        sameMergeField(list.entry, entry) &&
        needKeys.every(([name, key]) => (list.needs.get(name) ?? key) === key) &&
        (sharing == null || !list.members.some(other => sharing.conflicts(other, member))),
    );
    if (index === -1) {
      index = lists.push({ entry, needs: new Map(), members: [] }) - 1;
    }
    const list = lists[index]!;
    for (const [name, key] of needKeys) {
      list.needs.set(name, key);
    }
    list.members.push(member);
    return index;
  });
  return lists.length > 1 ? assigned : undefined;
}
