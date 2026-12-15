import {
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

export type VariableCoerceResult =
  | { ok: true; value: unknown }
  | { ok: false; error: GraphQLError };

/**
 * Plan-time coercer for one operation variable. Defaults and non-null checks
 * are compiled here. Execute calls {@link coerce} on first read only.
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
};

export type QueryPlanVariableCoercers = ReadonlyMap<string, CompiledVariableCoercer>;

function printPath(path: Path): string {
  if (path.length === 0) {
    return '';
  }
  return ` at ${path
    .map(key => (typeof key === 'number' ? `[${key}]` : `.${key}`))
    .join('')}`;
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
    const fields = Object.values(type.getFields()).map(field => ({
      name: field.name,
      required: isNonNullType(field.type) && field.defaultValue === undefined,
      hasDefault: field.defaultValue !== undefined,
      defaultValue: field.defaultValue,
      coerce: compileType(field.type, cache, onLeafError),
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
            out[field.name] = field.defaultValue;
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
          error instanceof Error && error.message
            ? error.message
            : `Expected type "${leaf.name}".`;
        onLeafError(message, path);
        return FAIL;
      }
    };
  }

  cache.set(type, compiled);
  return compiled;
}

/**
 * Compile one coercer per operation variable. Defaults are coerced once at
 * plan time. Execute only runs {@link CompiledVariableCoercer.coerce} for
 * names that are actually read.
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
      coerce(wireValue: unknown): VariableCoerceResult {
        if (wireValue === undefined) {
          if (hasDefault) {
            return { ok: true, value: defaultValue };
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
