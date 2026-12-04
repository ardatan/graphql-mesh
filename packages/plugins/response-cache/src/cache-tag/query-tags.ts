import type {
  DirectiveNode,
  DocumentNode,
  FragmentDefinitionNode,
  GraphQLSchema,
  SelectionSetNode,
} from 'graphql';
import {
  doTypesOverlap,
  getArgumentValues,
  getOperationAST,
  getVariableValues,
  isCompositeType,
  Kind,
  valueFromASTUntyped,
} from 'graphql';
import { asGetArgumentValuesVariables } from '@graphql-tools/utils';
import type { SchemaCacheTagHints } from './schema-hints.js';
import { renderTemplate } from './template.js';

function getCoercedVariables(
  schema: GraphQLSchema,
  operation: ReturnType<typeof getOperationAST>,
  rawVariableValues: Record<string, unknown> | null | undefined,
): Record<string, unknown> {
  if (!operation?.variableDefinitions?.length) {
    return rawVariableValues ?? {};
  }
  try {
    const coercedResult = getVariableValues(
      schema,
      operation.variableDefinitions,
      rawVariableValues ?? {},
    ) as {
      errors?: readonly unknown[];
      coerced?: Record<string, unknown>;
      variableValues?: { coerced: Record<string, unknown> };
    };
    if (!coercedResult.errors?.length) {
      if (coercedResult.variableValues?.coerced) {
        return coercedResult.variableValues.coerced;
      }
      if (coercedResult.coerced) {
        return coercedResult.coerced;
      }
    }
  } catch {
    // Fall back to raw variables + AST defaults below.
  }
  const merged: Record<string, unknown> = {};
  for (const varDef of operation.variableDefinitions) {
    const varName = varDef.variable.name.value;
    if (rawVariableValues && Object.prototype.hasOwnProperty.call(rawVariableValues, varName)) {
      merged[varName] = rawVariableValues[varName];
    } else if (varDef.defaultValue) {
      merged[varName] = valueFromASTUntyped(varDef.defaultValue);
    }
  }
  return merged;
}

function evalBooleanDirective(
  directive: DirectiveNode,
  coercedVariables: Record<string, unknown>,
): boolean | undefined {
  const ifArg = directive.arguments?.find(arg => arg.name.value === 'if');
  if (!ifArg) {
    return undefined;
  }
  if (ifArg.value.kind === Kind.BOOLEAN) {
    return ifArg.value.value;
  }
  if (ifArg.value.kind === Kind.VARIABLE) {
    const val = coercedVariables[ifArg.value.name.value];
    return typeof val === 'boolean' ? val : undefined;
  }
  return undefined;
}

function shouldIncludeSelection(
  node: { directives?: readonly DirectiveNode[] },
  coercedVariables: Record<string, unknown>,
): boolean {
  if (!node.directives?.length) {
    return true;
  }
  for (const directive of node.directives) {
    if (directive.name.value === 'skip') {
      if (evalBooleanDirective(directive, coercedVariables) === true) {
        return false;
      }
    } else if (directive.name.value === 'include') {
      if (evalBooleanDirective(directive, coercedVariables) === false) {
        return false;
      }
    }
  }
  return true;
}

export function collectQueryFieldCacheTags(params: {
  schema: GraphQLSchema;
  document: DocumentNode;
  operationName?: string | null;
  variableValues?: Record<string, unknown> | null;
  hints: SchemaCacheTagHints;
}): Set<string> {
  const tags = new Set<string>();
  const { schema, document, operationName, variableValues, hints } = params;
  if (hints.queryFields.size === 0) {
    return tags;
  }
  const operation = getOperationAST(document, operationName ?? undefined);
  if (!operation || operation.operation !== 'query') {
    return tags;
  }
  const queryType = schema.getQueryType();
  if (!queryType) {
    return tags;
  }

  const coercedVariables = getCoercedVariables(schema, operation, variableValues);
  const argVars = asGetArgumentValuesVariables(coercedVariables);
  const fragmentsByName = new Map<string, FragmentDefinitionNode>();
  for (const def of document.definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragmentsByName.set(def.name.value, def);
    }
  }
  const visitedFragments = new Set<string>();
  const queryFields = queryType.getFields();

  const walkRootSelectionSet = (selectionSet: SelectionSetNode) => {
    for (const selection of selectionSet.selections) {
      if (!shouldIncludeSelection(selection, coercedVariables)) {
        continue;
      }
      if (selection.kind === Kind.FIELD) {
        const fieldName = selection.name.value;
        const templates = hints.queryFields.get(fieldName);
        if (!templates?.length) {
          continue;
        }
        const fieldDef = queryFields[fieldName];
        let args: Record<string, unknown> = {};
        if (fieldDef && templates.some(t => t.hasArgsPlaceholders)) {
          try {
            args = getArgumentValues(fieldDef, selection, argVars);
          } catch {
            args = {};
          }
        }
        for (const template of templates) {
          const rendered = renderTemplate(template, args, false);
          if (rendered.length > 0) {
            tags.add(rendered);
          }
        }
      } else if (selection.kind === Kind.INLINE_FRAGMENT) {
        if (!selection.typeCondition) {
          walkRootSelectionSet(selection.selectionSet);
        } else {
          const condType = schema.getType(selection.typeCondition.name.value);
          if (
            condType &&
            isCompositeType(condType) &&
            doTypesOverlap(schema, queryType, condType)
          ) {
            walkRootSelectionSet(selection.selectionSet);
          }
        }
      } else if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragName = selection.name.value;
        if (visitedFragments.has(fragName)) {
          continue;
        }
        const fragment = fragmentsByName.get(fragName);
        if (fragment) {
          const condType = schema.getType(fragment.typeCondition.name.value);
          if (
            condType &&
            isCompositeType(condType) &&
            doTypesOverlap(schema, queryType, condType)
          ) {
            visitedFragments.add(fragName);
            walkRootSelectionSet(fragment.selectionSet);
          }
        }
      }
    }
  };

  walkRootSelectionSet(operation.selectionSet);
  return tags;
}
