import {
  isAbstractType,
  isNonNullType,
  isObjectType,
  Kind,
  type DirectiveNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { directivesGateKey } from '../selection/setBasics.js';
import { selectionIdentity } from './fetchKeys.js';
import { requiresDepsForField } from './requiresMore.js';
import { collectReusedNameUses, fieldValueKey } from './reusedResponseNames.js';

type EntitySelection = { entityTypeName: string; selectionSet: SelectionSetNode };

/**
 * `gates` identifies the non-null fields with `@requires` inputs of a fragment and the conditions
 * inside it, or is undefined when it has none.
 */
type FragmentNeeds = { needs: ReadonlySet<string>; gates: number | undefined };

function possibleTypeNames(schema: GraphQLSchema, typeName: string): string[] {
  const type = schema.getType(typeName);
  return isAbstractType(type) ? schema.getPossibleTypes(type).map(t => t.name) : [typeName];
}

function gateKeys(directives: readonly DirectiveNode[] | undefined): string[] {
  return directives?.map(directive => `@${directivesGateKey([directive])}`) ?? [];
}

function isNonNullField(schema: GraphQLSchema, typeName: string, fieldName: string): boolean {
  const type = schema.getType(typeName);
  return isObjectType(type) && isNonNullType(type.getFields()[fieldName]?.type);
}

/**
 * Pick an entity list for each batch member. Every inline fragment in a list
 * runs for every entity of its type in that list, and its values are written to
 * all of them. Members may share a list only when both are harmless:
 * - They load the same `@requires` inputs. Otherwise a field runs for an entity
 *   that has no value for its input.
 * - They select the same non-null `@requires` fields under the same `@skip` and
 *   `@include` conditions. The input can be `null`, and a non-null field that fails
 *   on it nulls an entity that did not select it.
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
  reusedResponseNames: ReadonlySet<string>,
  fragments?: Record<string, FragmentDefinitionNode>,
): number[] | undefined {
  if (stitchingInfo == null || members.length < 2) {
    return undefined;
  }

  const inputsByField = new Map<string, readonly string[]>();
  const inputsOf = (typeName: string, fieldName: string): readonly string[] => {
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

  /** What each shared fragment needs, read once and without the conditions around it. */
  const summaries = new Map<string, Map<string, FragmentNeeds>>();
  const gateIds = new Map<string, number>();
  const addGated = (
    gated: Map<string, Set<string>> | undefined,
    name: string,
    needs: Set<string>,
    need: string,
  ) => {
    if (gated == null) {
      needs.add(need);
      return;
    }
    let own = gated.get(name);
    if (own == null) {
      own = new Set();
      gated.set(name, own);
    }
    own.add(need);
  };
  const summaryOf = (fragment: FragmentDefinitionNode): Map<string, FragmentNeeds> => {
    let summary = summaries.get(fragment.name.value);
    if (summary == null) {
      summary = new Map();
      summaries.set(fragment.name.value, summary);
      const typeName = fragment.typeCondition.name.value;
      const needsByType = new Map<string, Set<string>>();
      for (const name of possibleTypeNames(schema, typeName)) {
        needsByType.set(name, new Set());
      }
      const gated = new Map<string, Set<string>>();
      collectNeeds(fragment.selectionSet.selections, typeName, needsByType, [], gated);
      for (const [name, needs] of needsByType) {
        if (!needs.size) {
          continue;
        }
        const own = gated.get(name);
        let gates: number | undefined;
        if (own) {
          const key = [...own].sort().join('\0');
          gates = gateIds.get(key);
          if (gates == null) {
            gates = gateIds.size;
            gateIds.set(key, gates);
          }
        }
        summary.set(name, { needs, gates });
      }
    }
    return summary;
  };

  const collectNeeds = (
    selections: readonly SelectionNode[],
    typeName: string,
    needsByType: Map<string, Set<string>>,
    parentGates: readonly string[] = [],
    gated?: Map<string, Set<string>>,
  ) => {
    const possible = possibleTypeNames(schema, typeName);
    for (const selection of selections) {
      if (selection.kind === Kind.FIELD) {
        const own = inputsOf(typeName, selection.name.value);
        const reusedNameUses = new Set<string>();
        if (reusedResponseNames.size) {
          collectReusedNameUses(
            schema,
            typeName,
            [selection],
            reusedResponseNames,
            reusedNameUses,
            '',
            fragments && { fragments, seen: new Set() },
          );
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
          if (inputs.length && isNonNullField(schema, name, selection.name.value)) {
            const gates = [...parentGates, ...gateKeys(selection.directives)].sort();
            addGated(gated, name, needs, `!${fieldValueKey(selection)}${gates.join('')}`);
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
          selection.directives?.length
            ? [...parentGates, ...gateKeys(selection.directives)]
            : parentGates,
          gated,
        );
      } else if (selection.kind === Kind.FRAGMENT_SPREAD && fragments) {
        const fragment = fragments[selection.name.value];
        if (fragment == null) {
          continue;
        }
        for (const [name, inner] of summaryOf(fragment)) {
          const needs = needsByType.get(name);
          if (needs == null) {
            continue;
          }
          for (const need of inner.needs) {
            needs.add(need);
          }
          if (inner.gates != null) {
            // Name the conditions of the fragment and of the spread instead of every combination.
            const gates = [...parentGates, ...gateKeys(selection.directives)].sort();
            addGated(gated, name, needs, `!...${inner.gates}${gates.join('')}`);
          }
        }
      }
    }
  };

  const lists: Array<Map<string, string>> = [];
  const assigned = members.map(member => {
    const needsByType = new Map<string, Set<string>>();
    for (const name of possibleTypeNames(schema, member.entityTypeName)) {
      needsByType.set(name, new Set());
    }
    collectNeeds(member.selectionSet.selections, member.entityTypeName, needsByType);
    const needKeys = [...needsByType].map(
      ([name, needs]) => [name, [...needs].sort().join('\0')] as const,
    );
    let index = lists.findIndex(list =>
      needKeys.every(([name, key]) => (list.get(name) ?? key) === key),
    );
    if (index === -1) {
      index = lists.push(new Map()) - 1;
    }
    for (const [name, key] of needKeys) {
      lists[index]!.set(name, key);
    }
    return index;
  });
  return lists.length > 1 ? assigned : undefined;
}
