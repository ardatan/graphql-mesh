import {
  Kind,
  type DocumentNode,
  type FieldNode,
  type GraphQLResolveInfo,
  type OperationTypeNode,
  type SelectionSetNode,
} from 'graphql';
import {
  createRequest,
  finalizeGatewayRequest,
  prepareGatewayDocument,
  type DelegationContext,
  type Subschema,
} from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import {
  EMPTY_ARRAY,
  type PlanDraftNode,
  type StitchDelegatedDocument,
  type StitchDelegatedVariableBind,
} from '../../types.js';
import { stampFragments, stampOperation, type PlanCtx } from '../resolveTo/deps.js';

function targetSchemaOf(subschema: Subschema) {
  return subschema.transformedSchema ?? subschema.schema;
}

function argNames(subschema: Subschema, operation: OperationTypeNode, fieldName: string): string[] {
  const schema = targetSchemaOf(subschema);
  const root = getDefinedRootType(schema, operation);
  return root.getFields()[fieldName]?.args.map(arg => arg.name) ?? [];
}

export function compileDelegatedDocument(
  planCtx: PlanCtx,
  subschema: Subschema,
  operation: OperationTypeNode,
  fieldName: string,
  selectionSet: SelectionSetNode | undefined,
  fieldNode: FieldNode,
): StitchDelegatedDocument | undefined {
  const schema = targetSchemaOf(subschema);
  const args: Record<string, unknown> = Object.create(null);
  for (const name of argNames(subschema, operation, fieldName)) {
    args[name] = null;
  }
  const info = {
    schema: planCtx.schema,
    fragments: stampFragments(planCtx),
    operation: stampOperation(planCtx),
    variableValues: {},
    fieldNodes: [fieldNode],
    fieldName,
  } as unknown as GraphQLResolveInfo;
  const request = createRequest({
    subgraphName: subschema.name,
    fragments: Object.values(stampFragments(planCtx)),
    rootValue: undefined,
    targetOperationName: stampOperation(planCtx).name?.value,
    targetOperation: operation,
    targetSchema: schema,
    targetFieldName: fieldName,
    selectionSet,
    fieldNodes: [fieldNode],
    context: planCtx.context,
    info,
    args,
  });
  const operationDefinition = request.document.definitions.find(
    definition => definition.kind === Kind.OPERATION_DEFINITION,
  );
  if (operationDefinition == null || operationDefinition.kind !== Kind.OPERATION_DEFINITION) {
    return undefined;
  }
  const field = operationDefinition.selectionSet.selections[0];
  const argVariables: Record<string, string> = {};
  if (field?.kind === Kind.FIELD) {
    for (const argument of field.arguments ?? []) {
      if (argument.value.kind === Kind.VARIABLE) {
        argVariables[argument.name.value] = argument.value.name.value;
      }
    }
  }
  const delegationContext = {
    subschema,
    subschemaConfig: subschema,
    targetSchema: subschema.schema,
    operation,
    fieldName,
    context: planCtx.context,
    info,
    returnType: getDefinedRootType(schema, operation).getFields()[fieldName]?.type,
    transforms:
      subschema.transforms == null || subschema.transforms.length === 0
        ? EMPTY_ARRAY
        : subschema.transforms,
    transformedSchema: schema,
    skipTypeMerging: true,
  } as DelegationContext<any>;
  const rawTransforms = subschema.transforms;
  const transforms =
    rawTransforms == null || rawTransforms.length === 0
      ? EMPTY_ARRAY
      : rawTransforms.slice().reverse();
  const transformationContexts =
    transforms.length === 0
      ? EMPTY_ARRAY
      : transforms.map(() => Object.create(null) as Record<string, unknown>);
  const sourceDocument = prepareGatewayDocument(request.document, delegationContext);
  const sourceOperation = sourceDocument.definitions.find(
    definition => definition.kind === Kind.OPERATION_DEFINITION,
  );
  const sourceArgVariables: Record<string, string> = {};
  if (sourceOperation?.kind === Kind.OPERATION_DEFINITION) {
    // prepareGatewayDocument can insert `__typename` before the delegated field.
    const sourceField =
      sourceOperation.selectionSet.selections.find(
        selection => selection.kind === Kind.FIELD && selection.name.value === fieldName,
      ) ??
      sourceOperation.selectionSet.selections.find(
        selection => selection.kind === Kind.FIELD && (selection.arguments?.length ?? 0) > 0,
      );
    if (sourceField?.kind === Kind.FIELD) {
      for (const argument of sourceField.arguments ?? []) {
        if (argument.value.kind === Kind.VARIABLE) {
          sourceArgVariables[argument.name.value] = argument.value.name.value;
        }
      }
    }
  }
  let transformedRequest = {
    ...request,
    document: sourceDocument,
  };
  for (let index = 0; index < transforms.length; index++) {
    const transform = transforms[index];
    if (transform?.transformRequest) {
      transformedRequest = transform.transformRequest(
        transformedRequest,
        delegationContext,
        transformationContexts[index]!,
      );
    }
  }
  let overlappingAliases = false;
  const transformed = finalizeGatewayRequest(transformedRequest, delegationContext, () => {
    overlappingAliases = true;
  });
  const transformedOperation = transformed.document.definitions.find(
    definition => definition.kind === Kind.OPERATION_DEFINITION,
  );
  if (transformedOperation?.kind === Kind.OPERATION_DEFINITION) {
    const transformedField =
      transformedOperation.selectionSet.selections.find(
        selection => selection.kind === Kind.FIELD && selection.name.value === fieldName,
      ) ??
      transformedOperation.selectionSet.selections.find(
        selection => selection.kind === Kind.FIELD && (selection.arguments?.length ?? 0) > 0,
      );
    if (transformedField?.kind === Kind.FIELD) {
      for (const argument of transformedField.arguments ?? []) {
        if (argument.value.kind === Kind.VARIABLE && argVariables[argument.name.value] == null) {
          argVariables[argument.name.value] = argument.value.name.value;
        }
      }
    }
  }
  return {
    document: transformed.document as DocumentNode,
    sourceDocument,
    // transformResult unwraps by the delegation field name, which is the
    // gateway field passed to delegateToSchema, not the first subgraph selection.
    fieldName,
    argVariables,
    sourceArgVariables,
    sourceVariableBinds: (() => {
      const defs =
        sourceOperation?.kind === Kind.OPERATION_DEFINITION
          ? sourceOperation.variableDefinitions
          : undefined;
      if (defs == null || defs.length === 0) {
        return EMPTY_ARRAY as readonly StitchDelegatedVariableBind[];
      }
      const argNameByVariable = new Map<string, string>();
      for (const [argName, variableName] of Object.entries(sourceArgVariables)) {
        argNameByVariable.set(variableName, argName);
      }
      return defs.map(definition => {
        const name = definition.variable.name.value;
        const argName = argNameByVariable.get(name);
        return argName != null ? { name, argName } : { name };
      });
    })(),
    variableNames: (() => {
      const defs =
        transformedOperation?.kind === Kind.OPERATION_DEFINITION
          ? transformedOperation.variableDefinitions
          : undefined;
      if (defs == null || defs.length === 0) {
        return EMPTY_ARRAY as unknown as string[];
      }
      return defs.map(definition => definition.variable.name.value);
    })(),
    transformationContexts: transformationContexts as Array<Record<string, unknown>>,
    overlappingAliases,
  };
}

function stampFetch(
  node: Extract<PlanDraftNode, { kind: 'Fetch' }>,
  planCtx: PlanCtx,
): Extract<PlanDraftNode, { kind: 'Fetch' }> {
  if (node.resolveToWrite && node.rootField) {
    return {
      ...node,
      delegatedDocument: compileDelegatedDocument(
        planCtx,
        node.subschema,
        node.resolveToWrite.operation ?? stampOperation(planCtx).operation,
        node.rootField.name.value,
        node.rootField.selectionSet,
        node.rootField,
      ),
    };
  }
  if (node.rootField && node.subschema.transforms?.length) {
    return {
      ...node,
      delegatedDocument: compileDelegatedDocument(
        planCtx,
        node.subschema,
        stampOperation(planCtx).operation,
        node.rootField.name.value,
        node.rootField.selectionSet,
        node.rootField,
      ),
    };
  }
  return node;
}

export function stampDelegatedDocuments(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  if (root.kind === 'Sequence' || root.kind === 'Parallel') {
    return {
      kind: root.kind,
      nodes: root.nodes.map(node => stampDelegatedDocuments(node, planCtx)),
    };
  }
  if (root.kind === 'Condition') {
    return {
      ...root,
      ifClause: root.ifClause ? stampDelegatedDocuments(root.ifClause, planCtx) : undefined,
      elseClause: root.elseClause ? stampDelegatedDocuments(root.elseClause, planCtx) : undefined,
    };
  }
  if (root.kind === 'Island' || root.kind === 'Subscription') {
    return root.continue
      ? { ...root, continue: stampDelegatedDocuments(root.continue, planCtx) }
      : root;
  }
  if (root.kind === 'Fetch') {
    const stamped = stampFetch(root, planCtx);
    return stamped.continue
      ? { ...stamped, continue: stampDelegatedDocuments(stamped.continue, planCtx) }
      : stamped;
  }
  if (root.kind === 'BatchFetch') {
    const batch = root.resolveToBatch;
    const stamped =
      batch != null
        ? {
            ...root,
            delegatedDocument: compileDelegatedDocument(
              planCtx,
              root.subschema,
              batch.operation ?? stampOperation(planCtx).operation,
              batch.rootField.name.value,
              batch.rootField.selectionSet,
              batch.rootField,
            ),
          }
        : root;
    return stamped.continue
      ? { ...stamped, continue: stampDelegatedDocuments(stamped.continue, planCtx) }
      : stamped;
  }
  return root;
}
