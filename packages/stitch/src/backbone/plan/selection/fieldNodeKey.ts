import { Kind } from 'graphql';
import type { FieldNode, ValueNode } from 'graphql';

/** Argument/value identity without AST `loc` (parser locations must not split keys). */
export function valueNodeIdentity(value: ValueNode): unknown {
  switch (value.kind) {
    case Kind.VARIABLE:
      return { var: value.name.value };
    case Kind.INT:
    case Kind.FLOAT:
    case Kind.STRING:
    case Kind.BOOLEAN:
    case Kind.ENUM:
      return value.value;
    case Kind.NULL:
      return null;
    case Kind.LIST:
      // List element order is significant — do not sort.
      return value.values.map(valueNodeIdentity);
    case Kind.OBJECT:
      // Input object field order is insignificant — sort by name.
      return Object.fromEntries(
        [...value.fields]
          .sort((a, b) => (a.name.value < b.name.value ? -1 : a.name.value > b.name.value ? 1 : 0))
          .map(f => [f.name.value, valueNodeIdentity(f.value)]),
      );
  }
}

export function compareArgName(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** Stable identity for a field node including alias + arguments (requires keys). */
export function fieldNodeKey(field: FieldNode): string {
  const alias = field.alias?.value;
  const name = field.name.value;
  const args = field.arguments?.length
    ? JSON.stringify(
        [...field.arguments]
          .sort((a, b) => compareArgName(a.name.value, b.name.value))
          .map(a => [a.name.value, valueNodeIdentity(a.value)]),
      )
    : '';
  return `${alias ?? ''}:${name}:${args}`;
}
