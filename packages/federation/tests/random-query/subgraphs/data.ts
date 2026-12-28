import {
  getNamedType,
  isAbstractType,
  isEnumType,
  isLeafType,
  isListType,
  isNonNullType,
  isObjectType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLSchema,
} from 'graphql';
import { hash } from '../queries/random.js';
import type { Metadata } from './metadata.js';

/** A generated object. Its type and number decide every field value. */
export interface Obj {
  __typename: string;
  n: number;
}

export interface DataSet {
  name: string;
  /** How many objects exist per type. A small number makes queries meet the same object again. */
  objects: number;
  /** One nullable value in this many is null. 0 means none. */
  nullEvery: number;
  /** One scalar field in this many throws. 0 means none. */
  failEvery: number;
  variables: { a: boolean; b: boolean };
}

/**
 * Every query runs on all of them, because a wrong plan can still give the right answer when the
 * entity it forgot is null or was loaded elsewhere.
 */
export const DATA_SETS: readonly DataSet[] = [
  {
    name: 'full',
    objects: 1000,
    nullEvery: 0,
    failEvery: 0,
    variables: { a: true, b: false },
  },
  {
    name: 'overlapping',
    objects: 4,
    nullEvery: 9,
    failEvery: 0,
    variables: { a: false, b: true },
  },
  {
    name: 'sparse',
    objects: 1000,
    nullEvery: 5,
    failEvery: 0,
    variables: { a: true, b: true },
  },
  {
    name: 'failing',
    objects: 50,
    nullEvery: 9,
    failEvery: 12,
    variables: { a: false, b: false },
  },
];

export const ROOT: Obj = { __typename: 'Query', n: 0 };

/** The number of the first object. High, so that a key is never equal to an index by accident. */
const FIRST_NUMBER = 10_000;

/** The value of a key field. A text names its type and field, so a mix-up never goes unnoticed. */
export function keyValue(schema: GraphQLSchema, obj: Obj, fieldName: string): string | number {
  const { type } = (schema.getType(obj.__typename) as GraphQLObjectType).getFields()[fieldName]!;
  const number = FIRST_NUMBER + obj.n;
  return getNamedType(type).name === 'Int' ? number : `${fieldName}-${obj.__typename}-${number}`;
}

/** The object that a key value belongs to, if the value is right. */
export function objectOfKey(typename: string, value: unknown): Obj {
  return { __typename: typename, n: Number(/\d+$/.exec(String(value))?.[0]) - FIRST_NUMBER };
}

/**
 * Reads one field. It is a pure function of its arguments, so the reference and all subgraphs
 * agree on every value without sharing any state.
 *
 * @param required the `@requires` input, which becomes part of the value
 */
export type ReadField = (
  data: DataSet,
  obj: Obj,
  fieldName: string,
  args: Record<string, unknown>,
  required?: Record<string, unknown>,
) => unknown;

export function createReadField(schema: GraphQLSchema, metadata: Metadata): ReadField {
  return (data, obj, fieldName, args, required) => {
    const type = schema.getType(obj.__typename);
    if (!isObjectType(type)) {
      throw new Error(`${obj.__typename} is not an object type`);
    }
    const fieldType = type.getFields()[fieldName]!.type;
    const namedType = getNamedType(fieldType);
    if (metadata.isKeyField(type.name, fieldName) || namedType.name === 'ID') {
      return keyValue(schema, obj, fieldName);
    }
    const coordinate = `${type.name}.${fieldName}`;
    const argsText = Object.keys(args).length ? JSON.stringify(args) : '';
    const seed = [data.name, coordinate, obj.n, argsText];
    // What a gateway does with a field whose `@requires` input failed is open: it can skip the
    // field or send null. So those inputs never fail, and every query has one right answer.
    if (
      data.failEvery &&
      isLeafType(namedType) &&
      !metadata.isRequired(type.name, fieldName) &&
      hash('fail', ...seed) % data.failEvery === 0
    ) {
      throw new Error(`${coordinate} failed for ${obj.n}`);
    }

    const read = (outputType: GraphQLOutputType, position: string): unknown => {
      const h = hash('value', position, ...seed);
      if (isNonNullType(outputType)) {
        outputType = outputType.ofType;
      } else if (data.nullEvery && hash('null', position, ...seed) % data.nullEvery === 0) {
        return null;
      }
      if (isListType(outputType)) {
        const { ofType } = outputType;
        const length = data.nullEvery ? h % 4 : 2;
        return Array.from({ length }, (_, i) => read(ofType, `${position}.${i}`));
      }
      if (isAbstractType(outputType)) {
        const possibleTypes = schema.getPossibleTypes(outputType);
        const { name } = possibleTypes[h % possibleTypes.length]!;
        return { __typename: name, n: (h >>> 8) % data.objects };
      }
      if (isObjectType(outputType)) {
        return { __typename: outputType.name, n: h % data.objects };
      }
      if (isEnumType(outputType)) {
        const values = outputType.getValues();
        return values[h % values.length]!.value;
      }
      switch (outputType.name) {
        case 'Int':
          return h % 100000;
        case 'Boolean':
          return h % 2 === 0;
        default:
          return `${fieldName}-${type.name}-${obj.n}${argsText}${
            required ? JSON.stringify(required) : ''
          }`;
      }
    };
    return read(fieldType, '');
  };
}
