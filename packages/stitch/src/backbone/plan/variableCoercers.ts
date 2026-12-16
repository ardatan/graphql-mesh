import {
  astFromValue,
  getNullableType,
  GraphQLError,
  isInputObjectType,
  isInputType,
  isLeafType,
  isListType,
  isNonNullType,
  typeFromAST,
  valueFromAST,
  valueFromASTUntyped,
  type GraphQLInputType,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type VariableDefinitionNode,
} from 'graphql';

const FAIL = Symbol('stitch.variableCoerceFail');

type Path = ReadonlyArray<string | number>;

/**
 * GraphQL 17 stores argument / input-field defaults on `default` as
 * `{ value }` or `{ literal }`. `defaultValue` remains during deprecation.
 */
function resolveInputDefaultValue(
  field: { defaultValue?: unknown; default?: { value?: unknown; literal?: unknown } },
  inputType: GraphQLInputType,
  /**
   * Coerce `default.value` the same way as an explicit client value. Legacy
   * `defaultValue` and `default.literal` are already internal values.
   */
  coerceValue?: (value: unknown) => unknown | typeof FAIL,
): unknown {
  if (field.defaultValue !== undefined) {
    return field.defaultValue;
  }
  const def = field.default;
  if (def == null) {
    return undefined;
  }
  if ('value' in def && def.value !== undefined) {
    if (coerceValue != null) {
      const coerced = coerceValue(def.value);
      if (coerced !== FAIL) {
        return coerced;
      }
    }
    return def.value;
  }
  if (def.literal != null) {
    try {
      return valueFromAST(def.literal as Parameters<typeof valueFromAST>[0], inputType);
    } catch {
      try {
        return valueFromASTUntyped(def.literal as Parameters<typeof valueFromASTUntyped>[0]);
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/**
 * Per-request copy so resolvers cannot mutate plan-held list/input defaults.
 * Plain data / arrays / `Date` / `Map` / `Set` are copied through one identity
 * map so cycles and shared refs stay shared within the copy. Opaque scalar
 * runtimes (custom class instances, method-bearing plain objects) keep
 * identity — `structuredClone` would drop their methods or throw.
 */
function cloneDefaultValue(value: unknown, seen?: Map<object, unknown>): unknown {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (seen?.has(value)) {
    return seen.get(value);
  }
  if (Array.isArray(value)) {
    const out: unknown[] = [];
    const map = seen ?? new Map<object, unknown>();
    map.set(value, out);
    for (const entry of value) {
      out.push(cloneDefaultValue(entry, map));
    }
    return out;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    const map = seen ?? new Map<object, unknown>();
    if (value instanceof Date) {
      const out = new Date(value.getTime());
      map.set(value, out);
      return out;
    }
    if (value instanceof Map) {
      const out = new Map();
      map.set(value, out);
      for (const [key, entry] of value as Map<unknown, unknown>) {
        out.set(cloneDefaultValue(key, map), cloneDefaultValue(entry, map));
      }
      return out;
    }
    if (value instanceof Set) {
      const out = new Set();
      map.set(value, out);
      for (const entry of value as Set<unknown>) {
        out.add(cloneDefaultValue(entry, map));
      }
      return out;
    }
    // Custom class / host object: keep identity and register the share.
    map.set(value, value);
    return value;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record);
  // Method-bearing plain objects are custom-scalar runtime values, not input
  // bags. Keep identity so plan compile and request-time omit do not throw.
  for (const key of keys) {
    const child = record[key];
    if (typeof child === 'function' || typeof child === 'symbol') {
      return value;
    }
  }
  const out: Record<string, unknown> = Object.create(null);
  const map = seen ?? new Map<object, unknown>();
  map.set(value, out);
  for (const key of keys) {
    out[key] = cloneDefaultValue(record[key], map);
  }
  return out;
}

/** True when `inputType` (after NonNull / List wrappers) is `target`. */
function inputTypeRefersTo(inputType: GraphQLInputType, target: GraphQLInputType): boolean {
  let current: GraphQLInputType = inputType;
  for (;;) {
    if (isNonNullType(current)) {
      current = current.ofType;
      continue;
    }
    if (isListType(current)) {
      current = current.ofType;
      continue;
    }
    return current === target;
  }
}

export type VariableCoerceResult =
  { ok: true; value: unknown } | { ok: false; error: GraphQLError };

/**
 * Plan-time coercer for one operation variable. Defaults, non-null checks, and
 * GQL16 serialize-back live here. Execute calls {@link coerce} / {@link toWire}
 * without re-walking input type kinds.
 */
export type CompiledVariableCoercer = {
  name: string;
  def: VariableDefinitionNode;
  type: GraphQLInputType;
  /**
   * Coerce a wire value, or apply the plan default when the client omitted the
   * name (`undefined`). Does not read the wire map itself.
   */
  coerce: (wireValue: unknown) => VariableCoerceResult;
  /**
   * Serialize a coerced runtime value back to wire/input form (enum names,
   * JSON). Type shape is closed over at plan time.
   */
  toWire: (coerced: unknown) => unknown;
};

export type QueryPlanVariableCoercers = ReadonlyMap<string, CompiledVariableCoercer>;

function printPath(path: Path): string {
  if (path.length === 0) {
    return '';
  }
  return ` at ${path.map(key => (typeof key === 'number' ? `[${key}]` : `.${key}`)).join('')}`;
}

function invalidValueError(
  name: string,
  def: VariableDefinitionNode,
  message: string,
  path: Path = [],
): GraphQLError {
  return new GraphQLError(`Variable "$${name}" has invalid value${printPath(path)}: ${message}`, {
    nodes: def,
  });
}

function isIterableObject(value: unknown): value is Iterable<unknown> {
  return (
    typeof value === 'object' &&
    value != null &&
    typeof (value as { [Symbol.iterator]?: unknown })[Symbol.iterator] === 'function'
  );
}

function isObjectLike(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value != null;
}

type ValueCoercer = (value: unknown, path: Path) => unknown | typeof FAIL;

function compileType(
  type: GraphQLInputType,
  cache: Map<GraphQLInputType, ValueCoercer>,
  onLeafError: (message: string, path: Path) => void,
): ValueCoercer {
  const cached = cache.get(type);
  if (cached != null) {
    return cached;
  }

  let compiled: ValueCoercer = () => FAIL;
  // Placeholder so recursive input objects can close over this type.
  cache.set(type, (value, path) => compiled(value, path));

  if (isNonNullType(type)) {
    const inner = compileType(type.ofType, cache, onLeafError);
    compiled = (value, path) => {
      if (value == null) {
        return FAIL;
      }
      return inner(value, path);
    };
  } else if (isListType(type)) {
    const item = compileType(type.ofType, cache, onLeafError);
    compiled = (value, path) => {
      if (value == null) {
        return null;
      }
      if (!isIterableObject(value)) {
        const one = item(value, path);
        return one === FAIL ? FAIL : [one];
      }
      const out: unknown[] = [];
      let index = 0;
      for (const entry of value) {
        const coerced = item(entry, [...path, index++]);
        if (coerced === FAIL) {
          return FAIL;
        }
        out.push(coerced);
      }
      return out;
    };
  } else if (isInputObjectType(type)) {
    // Compile nested coercers first, then install `compiled`, then resolve
    // defaults. Self-referencing fields must not coerce defaults through the
    // FAIL placeholder returned while this type is still initializing.
    const fieldDefs = Object.values(type.getFields()).map(field => ({
      field,
      coerce: compileType(field.type, cache, onLeafError),
    }));
    const fields: Array<{
      name: string;
      required: boolean;
      hasDefault: boolean;
      defaultValue: unknown;
      coerce: ValueCoercer;
    }> = fieldDefs.map(({ field, coerce }) => ({
      name: field.name,
      required: isNonNullType(field.type),
      hasDefault: false,
      defaultValue: undefined,
      coerce,
    }));
    const fieldNames = new Set(fields.map(field => field.name));
    const oneOf = type.isOneOf === true;
    const typeName = type.name;
    compiled = (value, path) => {
      if (value == null) {
        return null;
      }
      if (!isObjectLike(value) || Array.isArray(value)) {
        onLeafError(`Expected type "${typeName}" to be an object.`, path);
        return FAIL;
      }
      let defined = 0;
      for (const key of Object.keys(value)) {
        if (value[key] === undefined) {
          continue;
        }
        defined += 1;
        if (!fieldNames.has(key)) {
          onLeafError(`Field "${key}" is not defined by type "${typeName}".`, path);
          return FAIL;
        }
      }
      const out: Record<string, unknown> = Object.create(null);
      for (const field of fields) {
        const fieldValue = value[field.name];
        if (fieldValue === undefined) {
          if (field.required) {
            onLeafError(`Field "${field.name}" of required type was not provided.`, path);
            return FAIL;
          }
          if (field.hasDefault) {
            out[field.name] = cloneDefaultValue(field.defaultValue);
          }
        } else {
          const coerced = field.coerce(fieldValue, [...path, field.name]);
          if (coerced === FAIL) {
            return FAIL;
          }
          out[field.name] = coerced;
        }
      }
      // OneOf is part of the input-object shape graphql-js enforces during
      // coerce. Keep the same rule here so a used invalid OneOf still fails
      // the request; there is no separate stitch-level OneOf pass.
      if (oneOf) {
        const keys = Object.keys(out);
        if (defined !== 1 || keys.length !== 1 || out[keys[0]] === null) {
          onLeafError(
            `Within OneOf Input Object type "${typeName}", exactly one field must be specified, and the value for that field must be non-null.`,
            path,
          );
          return FAIL;
        }
      }
      return out;
    };

    const finalizeFieldDefault = (i: number) => {
      const { field, coerce } = fieldDefs[i]!;
      const defaultValue = resolveInputDefaultValue(field, field.type, value => coerce(value, []));
      const entry = fields[i]!;
      entry.defaultValue = defaultValue;
      entry.hasDefault = defaultValue !== undefined;
      entry.required = isNonNullType(field.type) && defaultValue === undefined;
    };
    // Non-self-referential defaults first so a later recursive default can
    // pick up sibling field defaults regardless of SDL / config field order.
    for (let i = 0; i < fieldDefs.length; i++) {
      if (!inputTypeRefersTo(fieldDefs[i]!.field.type, type)) {
        finalizeFieldDefault(i);
      }
    }
    for (let i = 0; i < fieldDefs.length; i++) {
      if (inputTypeRefersTo(fieldDefs[i]!.field.type, type)) {
        finalizeFieldDefault(i);
      }
    }
  } else if (isLeafType(type)) {
    const leaf = type;
    compiled = (value, path) => {
      if (value == null) {
        return null;
      }
      try {
        // GraphQL 17 leaf types may expose coerceInputValue; GraphQL 16 uses parseValue.
        const leafWithCoerce = leaf as unknown as {
          coerceInputValue?: (v: unknown) => unknown;
        };
        const coerced =
          typeof leafWithCoerce.coerceInputValue === 'function'
            ? leafWithCoerce.coerceInputValue(value)
            : leaf.parseValue(value);
        if (coerced === undefined) {
          onLeafError(`Expected type "${leaf.name}".`, path);
          return FAIL;
        }
        return coerced;
      } catch (error) {
        const message =
          error instanceof Error && error.message ? error.message : `Expected type "${leaf.name}".`;
        onLeafError(message, path);
        return FAIL;
      }
    };
  }

  cache.set(type, compiled);
  return compiled;
}

type ValueToWire = (coerced: unknown) => unknown;

/**
 * Compile serialize-back for one input type. List / input-object / leaf shape
 * is fixed at plan time so execute does not re-run isListType / isInputObject.
 */
function compileToWire(
  type: GraphQLInputType,
  cache: Map<GraphQLInputType, ValueToWire>,
): ValueToWire {
  const cached = cache.get(type);
  if (cached != null) {
    return cached;
  }

  let compiled: ValueToWire = value => value;
  cache.set(type, value => compiled(value));

  const nullable = getNullableType(type);
  if (isListType(nullable)) {
    const item = compileToWire(nullable.ofType, cache);
    compiled = coerced => {
      if (coerced == null) {
        return coerced;
      }
      if (!Array.isArray(coerced)) {
        return coerced;
      }
      return coerced.map(entry => item(entry));
    };
  } else if (isInputObjectType(nullable)) {
    const fields = Object.entries(nullable.getFields()).map(([fieldName, field]) => ({
      name: fieldName,
      toWire: compileToWire(field.type, cache),
    }));
    compiled = coerced => {
      if (coerced == null) {
        return coerced;
      }
      if (typeof coerced !== 'object') {
        return coerced;
      }
      const out: Record<string, unknown> = Object.create(null);
      for (const field of fields) {
        if (!Object.prototype.hasOwnProperty.call(coerced, field.name)) {
          continue;
        }
        out[field.name] = field.toWire((coerced as Record<string, unknown>)[field.name]);
      }
      return out;
    };
  } else if (isLeafType(nullable)) {
    const leaf = nullable;
    // astFromValue wants the original (possibly NonNull) type wrapper.
    const astType = type;
    compiled = coerced => {
      if (coerced == null) {
        return coerced;
      }
      try {
        const ast = astFromValue(coerced, astType);
        if (ast == null) {
          return coerced;
        }
        const serialized = valueFromASTUntyped(ast);
        try {
          leaf.parseValue(serialized);
          return serialized;
        } catch {
          return coerced;
        }
      } catch {
        return coerced;
      }
    };
  } else {
    compiled = coerced => coerced;
  }

  cache.set(type, compiled);
  return compiled;
}

/**
 * Compile one coercer per operation variable. Defaults and wire serializers are
 * built once at plan time. Execute only runs {@link CompiledVariableCoercer.coerce}
 * / {@link CompiledVariableCoercer.toWire} for names that are needed.
 */
export function compileVariableCoercers(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
): QueryPlanVariableCoercers | undefined {
  const defs = operation.variableDefinitions;
  if (defs == null || defs.length === 0) {
    return undefined;
  }

  const out = new Map<string, CompiledVariableCoercer>();
  const wireCache = new Map<GraphQLInputType, ValueToWire>();
  for (const def of defs) {
    const name = def.variable.name.value;
    const inputType = typeFromAST(schema, def.type);
    if (inputType == null || !isInputType(inputType)) {
      continue;
    }

    let lastLeafMessage = 'Expected a valid input value.';
    let lastLeafPath: Path = [];
    const onLeafError = (message: string, path: Path) => {
      lastLeafMessage = message;
      lastLeafPath = path;
    };
    const typeCache = new Map<GraphQLInputType, ValueCoercer>();
    const valueCoercer = compileType(inputType, typeCache, onLeafError);
    const toWire = compileToWire(inputType, wireCache);

    let hasDefault = false;
    let defaultValue: unknown;
    if (def.defaultValue != null) {
      try {
        defaultValue = valueFromAST(def.defaultValue, inputType);
        hasDefault = true;
      } catch {
        try {
          defaultValue = valueFromASTUntyped(def.defaultValue);
          hasDefault = true;
        } catch {
          hasDefault = false;
        }
      }
    }

    const nonNull = isNonNullType(inputType);
    const typeLabel = String(inputType);

    out.set(name, {
      name,
      def,
      type: inputType,
      toWire,
      coerce(wireValue: unknown): VariableCoerceResult {
        if (wireValue === undefined) {
          if (hasDefault) {
            return { ok: true, value: cloneDefaultValue(defaultValue) };
          }
          if (nonNull) {
            return {
              ok: false,
              error: invalidValueError(
                name,
                def,
                `Expected a value of non-null type "${typeLabel}" to be provided.`,
              ),
            };
          }
          return { ok: true, value: undefined };
        }
        if (wireValue === null && nonNull) {
          return {
            ok: false,
            error: invalidValueError(
              name,
              def,
              `Expected value of non-null type "${typeLabel}" not to be null.`,
            ),
          };
        }
        lastLeafMessage = 'Expected a valid input value.';
        lastLeafPath = [];
        const coerced = valueCoercer(wireValue, []);
        if (coerced === FAIL) {
          return {
            ok: false,
            error: invalidValueError(name, def, lastLeafMessage, lastLeafPath),
          };
        }
        return { ok: true, value: coerced };
      },
    });
  }

  return out.size > 0 ? out : undefined;
}
