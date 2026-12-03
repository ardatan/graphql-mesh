import {
  astFromValue,
  getNamedType,
  getNullableType,
  isInputObjectType,
  isInputType,
  isLeafType,
  isListType,
  Kind,
  print,
  typeFromAST,
  valueFromASTUntyped,
  visit,
  visitWithTypeInfo,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLInputObjectType,
  type GraphQLInputType,
  type GraphQLSchema,
  type NamedTypeNode,
  type ObjectFieldNode,
  type ObjectValueNode,
  type OperationDefinitionNode,
  type ValueNode,
} from 'graphql';
import {
  getTypeInfo,
  type DelegationContext,
  type SubschemaConfig,
  type Transform,
} from '@graphql-tools/delegate';
import {
  MapperKind,
  mapSchema,
  transformInputValue,
  type ExecutionRequest,
} from '@graphql-tools/utils';
import {
  type InputFieldNodeTransformer,
  type InputFieldTransformer,
  type InputObjectNodeTransformer,
} from '../types.js';

interface TransformInputObjectFieldsTransformationContext extends Record<string, any> {}

/**
 * Marker for an injected VARIABLE leaf that must not resolve until every
 * operation variable has been remapped (declaration-order independence).
 */
const UNRESOLVED_VARIABLE = Symbol.for('graphql-tools.wrap.unresolvedVariable');

type UnresolvedVariableRef = { readonly [UNRESOLVED_VARIABLE]: string };

function isUnresolvedVariableRef(value: unknown): value is UnresolvedVariableRef {
  return (
    value != null &&
    typeof value === 'object' &&
    Object.prototype.hasOwnProperty.call(value, UNRESOLVED_VARIABLE)
  );
}

/**
 * Second pass: resolve {@link UNRESOLVED_VARIABLE} markers against the final
 * variable map after every input object transform has run. Lookups recurse so
 * declaration order / multi-hop `$a → $b → $c` injections stay consistent.
 */
function resolveInjectedVariables(
  value: unknown,
  variables: Record<string, any>,
  resolving: Set<string> = new Set(),
): unknown {
  if (isUnresolvedVariableRef(value)) {
    const name = value[UNRESOLVED_VARIABLE];
    if (resolving.has(name)) {
      return undefined;
    }
    resolving.add(name);
    const resolved = resolveInjectedVariables(variables[name], variables, resolving);
    resolving.delete(name);
    return resolved;
  }
  if (Array.isArray(value)) {
    return value.map(item => resolveInjectedVariables(item, variables, resolving));
  }
  if (value != null && typeof value === 'object') {
    const proto = Object.getPrototypeOf(value);
    if (proto !== Object.prototype && proto !== null) {
      return value;
    }
    const out: Record<string, unknown> = Object.create(null);
    for (const key of Object.keys(value as Record<string, unknown>)) {
      out[key] = resolveInjectedVariables(
        (value as Record<string, unknown>)[key],
        variables,
        resolving,
      );
    }
    return out;
  }
  return value;
}

/**
 * Convert a transformed input AST back to JS without scalar parseLiteral /
 * input coercion. Opaque custom scalars (e.g. JSON whose parseLiteral returns
 * the AST node) must stay in external form for variables; injected String /
 * variable leaves still resolve via valueFromASTUntyped (or stay unresolved
 * until the second pass when `resolveVariables` is false).
 */
function jsFromTransformedInputAst(
  node: ValueNode,
  type: GraphQLInputType,
  originalJs: unknown,
  variables: Record<string, any> | undefined,
  resolveVariables = true,
): unknown {
  if (node.kind === Kind.NULL) {
    return null;
  }
  if (node.kind === Kind.VARIABLE) {
    if (!resolveVariables) {
      return { [UNRESOLVED_VARIABLE]: node.name.value } satisfies UnresolvedVariableRef;
    }
    return variables?.[node.name.value];
  }

  const nullableType = getNullableType(type);

  if (isListType(nullableType)) {
    const itemType = nullableType.ofType;
    if (node.kind !== Kind.LIST) {
      return [
        jsFromTransformedInputAst(
          node,
          itemType,
          Array.isArray(originalJs) ? originalJs[0] : originalJs,
          variables,
          resolveVariables,
        ),
      ];
    }
    return node.values.map((value, index) =>
      jsFromTransformedInputAst(
        value,
        itemType,
        Array.isArray(originalJs) ? originalJs[index] : undefined,
        variables,
        resolveVariables,
      ),
    );
  }

  if (isInputObjectType(nullableType)) {
    if (node.kind !== Kind.OBJECT) {
      return valueFromASTUntyped(node, resolveVariables ? variables : undefined);
    }
    return jsFromTransformedInputObject(
      node,
      nullableType,
      originalJs,
      variables,
      resolveVariables,
    );
  }

  // SCALAR / ENUM leaf — keep the original external value when unchanged so
  // opaque scalars are not re-coerced; convert only when the AST differs.
  if (originalJs !== undefined) {
    let originalAst: ValueNode | null | undefined;
    try {
      originalAst = astFromValue(originalJs, type);
    } catch {
      originalAst = null;
    }
    if (originalAst == null || print(originalAst) === print(node)) {
      return originalJs;
    }
    return valueFromASTUntyped(node, resolveVariables ? variables : undefined);
  }
  return valueFromASTUntyped(node, resolveVariables ? variables : undefined);
}

function jsFromTransformedInputObject(
  node: ObjectValueNode,
  type: GraphQLInputObjectType,
  originalJs: unknown,
  variables: Record<string, any> | undefined,
  resolveVariables = true,
): Record<string, unknown> {
  const result: Record<string, unknown> = Object.create(null);
  const fields = type.getFields();
  const originalObj =
    originalJs != null && typeof originalJs === 'object' && !Array.isArray(originalJs)
      ? (originalJs as Record<string, unknown>)
      : undefined;

  for (const fieldNode of node.fields) {
    const fieldName = fieldNode.name.value;
    const field = fields[fieldName];
    if (field == null) {
      continue;
    }
    const hadOriginal =
      originalObj != null && Object.prototype.hasOwnProperty.call(originalObj, fieldName);
    const named = getNamedType(field.type);

    if (isLeafType(named) && hadOriginal && fieldNode.value.kind !== Kind.VARIABLE) {
      // Lists of opaque leaves: compare/convert per item so an unchanged object
      // item is not re-stringified when a sibling literal changes.
      if (isListType(getNullableType(field.type))) {
        result[fieldName] = jsFromTransformedInputAst(
          fieldNode.value,
          field.type,
          originalObj![fieldName],
          variables,
          resolveVariables,
        );
        continue;
      }
      // Keep the original external value only when the transformer left this
      // leaf unchanged (identity custom scalars). Changed literals use
      // valueFromASTUntyped so they are not re-coerced via scalar parseLiteral.
      let originalAst: ValueNode | null | undefined;
      try {
        originalAst = astFromValue(originalObj![fieldName], field.type);
      } catch {
        originalAst = null;
      }
      if (originalAst == null) {
        result[fieldName] = originalObj![fieldName];
        continue;
      }
      if (print(originalAst) === print(fieldNode.value)) {
        result[fieldName] = originalObj![fieldName];
      } else {
        result[fieldName] = valueFromASTUntyped(
          fieldNode.value,
          resolveVariables ? variables : undefined,
        );
      }
      continue;
    }

    result[fieldName] = jsFromTransformedInputAst(
      fieldNode.value,
      field.type,
      hadOriginal ? originalObj![fieldName] : undefined,
      variables,
      resolveVariables,
    );
  }

  return result;
}

export default class TransformInputObjectFields<
  TContext = Record<string, any>,
> implements Transform<TransformInputObjectFieldsTransformationContext, TContext> {
  private readonly inputFieldTransformer: InputFieldTransformer;
  private readonly inputFieldNodeTransformer: InputFieldNodeTransformer | undefined;

  private readonly inputObjectNodeTransformer: InputObjectNodeTransformer | undefined;

  private transformedSchema: GraphQLSchema | undefined;
  /** Pre-filter schema — needed so variable injection can rebuild fields removed from the public schema. */
  private originalSchema: GraphQLSchema | undefined;
  private mapping: Record<string, Record<string, string>>;

  constructor(
    inputFieldTransformer: InputFieldTransformer,
    inputFieldNodeTransformer?: InputFieldNodeTransformer,
    inputObjectNodeTransformer?: InputObjectNodeTransformer,
  ) {
    this.inputFieldTransformer = inputFieldTransformer;
    this.inputFieldNodeTransformer = inputFieldNodeTransformer;
    this.inputObjectNodeTransformer = inputObjectNodeTransformer;
    this.mapping = Object.create(null);
  }

  private _getTransformedSchema() {
    const transformedSchema = this.transformedSchema;
    if (transformedSchema === undefined) {
      throw new Error(
        `The TransformInputObjectFields transform's  "transformRequest" and "transformResult" methods cannot be used without first calling "transformSchema".`,
      );
    }
    return transformedSchema;
  }

  public transformSchema(
    originalWrappingSchema: GraphQLSchema,
    _subschemaConfig: SubschemaConfig<any, any, any, TContext>,
  ): GraphQLSchema {
    this.originalSchema = originalWrappingSchema;
    this.transformedSchema = mapSchema(originalWrappingSchema, {
      [MapperKind.INPUT_OBJECT_FIELD]: (inputFieldConfig, fieldName, typeName) => {
        const transformedInputField = this.inputFieldTransformer(
          typeName,
          fieldName,
          inputFieldConfig,
        );
        if (Array.isArray(transformedInputField)) {
          const newFieldName = transformedInputField[0];

          if (newFieldName !== fieldName) {
            if (!Object.prototype.hasOwnProperty.call(this.mapping, typeName)) {
              this.mapping[typeName] = Object.create(null);
            }
            this.mapping[typeName][newFieldName] = fieldName;
          }
        }
        return transformedInputField;
      },
    });

    return this.transformedSchema;
  }

  public transformRequest(
    originalRequest: ExecutionRequest,
    _delegationContext: DelegationContext<TContext>,
    _transformationContext: TransformInputObjectFieldsTransformationContext,
  ): ExecutionRequest {
    // Copy so we do not mutate the caller's map mid-loop (cross-variable
    // injections must not observe a half-transformed bag).
    const originalVariables: Record<string, any> = { ...(originalRequest.variables ?? {}) };
    const variableValues: Record<string, any> = { ...originalVariables };
    const fragments = Object.create(null);

    const operations: Array<OperationDefinitionNode> = [];

    for (const def of originalRequest.document.definitions) {
      if (def.kind === Kind.OPERATION_DEFINITION) {
        operations.push(def);
      } else if (def.kind === Kind.FRAGMENT_DEFINITION) {
        fragments[def.name.value] = def;
      }
    }

    // Phase 1: remap / transform every variable's JS value without resolving
    // injected VARIABLE nodes (leave UNRESOLVED_VARIABLE markers).
    for (const def of operations) {
      const variableDefs = def.variableDefinitions;
      if (variableDefs != null) {
        for (const variableDef of variableDefs) {
          const varName = variableDef.variable.name.value;
          // Cast to NamedTypeNode required until upcomming graphql releases will have TypeNode paramter
          if (!this.transformedSchema) {
            continue;
          }
          const varType = typeFromAST(this.transformedSchema, variableDef.type as NamedTypeNode);
          if (!isInputType(varType)) {
            continue;
          }
          const inputObjectNodeTransformer = this.inputObjectNodeTransformer;
          const originalSchema = this.originalSchema;
          variableValues[varName] = transformInputValue(
            varType,
            originalVariables[varName],
            undefined,
            (type, originalValue) => {
              const newValue = Object.create(null);
              const fields = type.getFields();
              for (const key in originalValue) {
                const field = fields[key];
                if (field != null) {
                  const newFieldName = this.mapping[type.name]?.[field.name];
                  if (newFieldName != null) {
                    newValue[newFieldName] = originalValue[field.name];
                  } else {
                    newValue[field.name] = originalValue[field.name];
                  }
                }
              }
              // Proxying often hoists input literals into variables, so the
              // OBJECT AST visitor never sees them — apply the node transformer
              // on the JS value via the original (pre-filter) input type.
              if (inputObjectNodeTransformer != null && originalSchema != null) {
                const originalType = originalSchema.getType(type.name);
                if (isInputObjectType(originalType)) {
                  let asAst: ReturnType<typeof astFromValue>;
                  try {
                    // Opaque custom scalars (e.g. JSON object values) throw here.
                    asAst = astFromValue(newValue, originalType);
                  } catch {
                    asAst = undefined;
                  }
                  if (asAst?.kind === Kind.OBJECT) {
                    const next = inputObjectNodeTransformer(type.name, asAst, originalRequest);
                    if (next != null) {
                      // resolveVariables=false: injected $other stays unresolved
                      // until phase 2 sees the final map (declaration-order safe).
                      return jsFromTransformedInputObject(
                        next,
                        originalType,
                        newValue,
                        originalVariables,
                        false,
                      );
                    }
                  }
                  // Keep remapped JS values when AST conversion fails or the
                  // transformer returns undefined/null.
                }
              }
              return newValue;
            },
          );
        }
      }
    }

    // Phase 2: resolve injected VARIABLE leaves against the completed map.
    for (const name of Object.keys(variableValues)) {
      variableValues[name] = resolveInjectedVariables(variableValues[name], variableValues);
    }

    for (const def of originalRequest.document.definitions.filter(
      def => def.kind === Kind.FRAGMENT_DEFINITION,
    )) {
      fragments[(def as FragmentDefinitionNode).name.value] = def;
    }
    const document = this.transformDocument(
      originalRequest.document,
      this.mapping,
      this.inputFieldNodeTransformer,
      this.inputObjectNodeTransformer,
      originalRequest,
    );

    return {
      ...originalRequest,
      document,
      variables: variableValues,
    };
  }

  private transformDocument(
    document: DocumentNode,
    mapping: Record<string, Record<string, string>>,
    inputFieldNodeTransformer: InputFieldNodeTransformer | undefined,
    inputObjectNodeTransformer: InputObjectNodeTransformer | undefined,
    request: ExecutionRequest,
  ): DocumentNode {
    const typeInfo = getTypeInfo(this._getTransformedSchema());
    const newDocument: DocumentNode = visit(
      document,
      visitWithTypeInfo(typeInfo, {
        [Kind.OBJECT]: {
          leave: (node: ObjectValueNode): ObjectValueNode | void => {
            const parentType = typeInfo.getInputType();
            if (parentType != null) {
              const parentTypeName = getNamedType(parentType).name;
              const newInputFields: Array<ObjectFieldNode> = [];

              for (const inputField of node.fields) {
                const newName = inputField.name.value;

                const transformedInputField =
                  inputFieldNodeTransformer != null
                    ? inputFieldNodeTransformer(parentTypeName, newName, inputField, request)
                    : inputField;

                if (Array.isArray(transformedInputField)) {
                  for (const individualTransformedInputField of transformedInputField) {
                    const typeMapping = mapping[parentTypeName];
                    if (typeMapping == null) {
                      newInputFields.push(individualTransformedInputField);
                      continue;
                    }

                    // Reverse-map each emitted node using its own name, not the
                    // original newName, so unmapped siblings (e.g. mode) pass through.
                    const emittedName = individualTransformedInputField.name.value;
                    const oldName = typeMapping[emittedName];
                    if (oldName == null) {
                      newInputFields.push(individualTransformedInputField);
                      continue;
                    }

                    newInputFields.push({
                      ...individualTransformedInputField,
                      name: {
                        ...individualTransformedInputField.name,
                        value: oldName,
                      },
                    });
                  }
                  continue;
                }

                const typeMapping = mapping[parentTypeName];
                if (typeMapping == null) {
                  newInputFields.push(transformedInputField);
                  continue;
                }

                const oldName = typeMapping[newName];
                if (oldName == null) {
                  newInputFields.push(transformedInputField);
                  continue;
                }

                newInputFields.push({
                  ...transformedInputField,
                  name: {
                    ...transformedInputField.name,
                    value: oldName,
                  },
                });
              }

              const newNode = {
                ...node,
                fields: newInputFields,
              };

              return inputObjectNodeTransformer != null
                ? inputObjectNodeTransformer(parentTypeName, newNode, request)
                : newNode;
            }
          },
        },
      }),
    );
    return newDocument;
  }
}
