import {
  doTypesOverlap,
  getNamedType,
  isAbstractType,
  isCompositeType,
  isInterfaceType,
  isObjectType,
  Kind,
  type DirectiveNode,
  type FieldNode,
  type SelectionNode,
} from 'graphql';
import { andRunIf, asRunIfDnf, isNeverRunIf, orRunIf } from '../../../runIf.js';
import { stripOwnSkipIncludeDirectives } from '../../complete/runIfRoot.js';
import { fieldResponseKey } from '../../optimize/fetchKeys.js';
import {
  fieldNodeKeyIgnoringAlias,
  planFieldNodesByField,
  type FieldNodesByFieldTable,
  type PlanCtx,
} from '../../resolveTo/deps.js';
import { gateCovers, withDirectives, type Gate } from '../dependencyRemaps/gates.js';
import { isSkipOrIncludeDirective } from '../mergeFieldsOccupancy.js';
import { stampSkipIncludeOntoFields } from '../skipIncludeStamp.js';

/** An input that other fields on the same object read, and when they read it. */
export type InputNeed = { inputs: FieldNode[]; gate: Gate };
export type InputNeeds = Map<string, InputNeed>;
export type InputUser = { field: FieldNode; gate: Gate; typeCondition?: string };

/** The `@skip` and `@include` conditions of a field. */
export function gateOf(directives: readonly DirectiveNode[] | undefined): Gate {
  const gate = withDirectives(undefined, directives);
  // `andRunIf` with an empty group turns a contradiction into a gate that never holds.
  return gate == null ? gate : andRunIf(gate, [[]]);
}

/** Inputs that fields read, by the type that holds them. */
export function inputReader(planCtx: PlanCtx) {
  const schema = planCtx.schema;
  let table: FieldNodesByFieldTable | undefined;
  let loaded = false;
  const cache = new Map<string, FieldNode[]>();
  const typeNamesOf = (typeName: string): string[] => {
    const type = schema.getType(typeName);
    return isAbstractType(type)
      ? [typeName, ...schema.getPossibleTypes(type).map(t => t.name)]
      : [typeName];
  };
  const inputsOf = (typeName: string, fieldName: string): FieldNode[] => {
    const id = `${typeName}.${fieldName}`;
    let inputs = cache.get(id);
    if (inputs == null) {
      if (!loaded) {
        table = planFieldNodesByField(planCtx);
        loaded = true;
      }
      const found = new Set<FieldNode>();
      for (const name of typeNamesOf(typeName)) {
        for (const input of table?.[name]?.[fieldName] ?? []) {
          if (input.name.value !== '__typename') {
            found.add(input);
          }
        }
      }
      inputs = [...found];
      cache.set(id, inputs);
    }
    return inputs;
  };
  const childTypeOf = (typeName: string | undefined, fieldName: string): string | undefined => {
    if (typeName == null) {
      return undefined;
    }
    for (const name of typeNamesOf(typeName)) {
      const type = schema.getType(name);
      const field =
        isObjectType(type) || isInterfaceType(type) ? type.getFields()[fieldName] : undefined;
      if (field) {
        return getNamedType(field.type).name;
      }
    }
    return undefined;
  };

  /**
   * Inputs the fields of one object read. `inherited` holds inputs that a field above
   * this object reads, such as `w` in `@requires(fields: "box { w }")`.
   */
  const needsOf = (
    typeName: string | undefined,
    users: readonly InputUser[],
    inherited?: InputNeeds,
  ): InputNeeds => {
    const needs: InputNeeds = new Map();
    const queue: InputUser[] = [...users];
    const need = (input: FieldNode, gate: Gate, typeCondition?: string) => {
      if (isNeverRunIf(gate)) {
        return;
      }
      const key = fieldResponseKey(input);
      const known = needs.get(key);
      if (known == null) {
        needs.set(key, { inputs: [input], gate });
      } else {
        if (!known.inputs.includes(input)) {
          known.inputs.push(input);
        }
        if (gateCovers(known.gate, gate)) {
          return;
        }
        known.gate = orRunIf(known.gate, gate);
      }
      // An input can read inputs of its own.
      queue.push({ field: input, gate: needs.get(key)!.gate, typeCondition });
    };
    for (const { inputs, gate } of inherited?.values() ?? []) {
      for (const input of inputs) {
        need(input, gate);
      }
    }
    for (const user of queue) {
      const from = user.typeCondition ?? typeName;
      if (from == null) {
        continue;
      }
      for (const input of inputsOf(from, user.field.name.value)) {
        need(input, user.gate, user.typeCondition ?? typeName);
      }
    }
    return needs;
  };
  const overlaps = (a: string, b: string): boolean => {
    if (a === b) {
      return true;
    }
    const left = schema.getType(a);
    const right = schema.getType(b);
    return isCompositeType(left) && isCompositeType(right) && doTypesOverlap(schema, left, right);
  };
  return { needsOf, childTypeOf, overlaps };
}

export type InputReader = ReturnType<typeof inputReader>;

/** The need for `field`, when it is the input that other fields read. */
export function inputNeedOf(needs: InputNeeds, field: FieldNode): InputNeed | undefined {
  const need = needs.get(fieldResponseKey(field));
  if (need == null) {
    return undefined;
  }
  // `years: years` is the same input as `years`.
  const key = fieldNodeKeyIgnoringAlias(field);
  return need.inputs.some(input => fieldNodeKeyIgnoringAlias(input) === key) ? need : undefined;
}

/** True when `gate` can leave out an input while another field reads it. */
export function leavesOutInput(need: InputNeed, gate: Gate): boolean {
  return !gateCovers(gate, need.gate);
}

function fieldsIn(selections: readonly SelectionNode[]): FieldNode[] {
  return selections.flatMap(selection => {
    if (selection.kind === Kind.FIELD) {
      return [selection];
    }
    return selection.kind === Kind.INLINE_FRAGMENT
      ? fieldsIn(selection.selectionSet.selections)
      : [];
  });
}

/** Inputs read below `need`. */
export function childInputNeeds(need: InputNeed | undefined): InputNeeds | undefined {
  if (need == null) {
    return undefined;
  }
  let children: InputNeeds | undefined;
  for (const input of need.inputs) {
    for (const child of fieldsIn(input.selectionSet?.selections ?? [])) {
      if (child.name.value === '__typename') {
        continue;
      }
      const key = fieldResponseKey(child);
      children ??= new Map();
      const known = children.get(key);
      if (known) {
        known.inputs.push(child);
      } else {
        children.set(key, { inputs: [child], gate: need.gate });
      }
    }
  }
  return children;
}

/**
 * The alternatives under which an input is fetched: its own conditions or the
 * conditions of the fields that read it. Empty when the input is always fetched.
 */
export function widenedGates(need: InputNeed, gate: Gate): DirectiveNode[][] {
  const widened = asRunIfDnf(orRunIf(gate, need.gate));
  return (widened ?? []).map(group =>
    group.map(({ variable, equals }) => ({
      kind: Kind.DIRECTIVE,
      name: { kind: Kind.NAME, value: equals ? 'include' : 'skip' },
      arguments: [
        {
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: 'if' },
          value: { kind: Kind.VARIABLE, name: { kind: Kind.NAME, value: variable } },
        },
      ],
    })),
  );
}

/**
 * Widen the `@skip` and `@include` conditions of fields that other fields read as inputs
 * under other conditions. `weight @include(if: $a) shipping @include(if: $b)` fetches
 * `weight` when `$a` or `$b` holds, and the response keeps `weight` only when `$a` holds.
 * Each alternative is one field node, and `widened` holds their response keys.
 */
export function withGatesOfReaders(
  reader: InputReader,
  typeName: string,
  fields: FieldNode[],
): { fields: FieldNode[]; widened: ReadonlySet<string> } {
  const widened = new Set<string>();
  if (!fields.some(field => field.directives?.some(isSkipOrIncludeDirective))) {
    return { fields, widened };
  }
  const users = fields.map(field => ({
    field,
    gate: gateOf(field.directives),
  }));
  const gates = new Map<string, Gate>();
  for (const { field, gate } of users) {
    const key = fieldResponseKey(field);
    gates.set(key, gates.has(key) ? orRunIf(gates.get(key), gate) : gate);
  }
  const needs = reader.needsOf(typeName, users);
  const next = users.flatMap(({ field, gate }) => {
    const need = gate != null ? inputNeedOf(needs, field) : undefined;
    const key = fieldResponseKey(field);
    if (need == null || !leavesOutInput(need, gates.get(key))) {
      return [field];
    }
    if (widened.has(key)) {
      return [];
    }
    widened.add(key);
    const bare = stripOwnSkipIncludeDirectives(field);
    const alternatives = widenedGates(need, gates.get(key));
    return alternatives.length
      ? alternatives.map(directives => stampSkipIncludeOntoFields([bare], directives)[0]!)
      : [bare];
  });
  return { fields: widened.size ? next : fields, widened };
}
