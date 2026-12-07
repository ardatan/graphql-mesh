import {
  getOperationAST,
  Kind,
  TypeInfo,
  visit,
  visitWithTypeInfo,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type OperationDefinitionNode,
} from 'graphql';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import type { StitchPlanPublish, StitchPlanPublishField } from '../types.js';
import {
  buildPubSubEntityResolutionMap,
  buildPubSubPublishKeyHints,
  injectPubSubPublishKeyFields,
  PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
  PUBSUB_PUBLISH_TYPENAME_ALIAS,
  type InjectPubSubPublishKeysResult,
} from './pubsubPublishKeys.js';

/**
 * Context key for the execute-time publisher callback (fusion / Mesh sets this;
 * stitch never imports fusion).
 */
export const STITCH_PUBLISH_RESULT = Symbol.for('graphql-tools.stitch.publishResult');

/**
 * Result flag: backbone already published + stripped injected aliases.
 * Fusion wrap skips its legacy handleResult path when this is set.
 */
export const STITCH_PUBLISH_DONE = Symbol.for('graphql-tools.stitch.publishDone');

export type StitchPublishResultArgs = {
  schema: GraphQLSchema;
  data: Record<string, unknown>;
  publish: StitchPlanPublish;
  requestDocument: DocumentNode;
  operationName?: string | null;
  context: unknown;
  variableValues: Record<string, unknown>;
};

export type StitchPublishResultFn = (args: StitchPublishResultArgs) => void | Promise<void>;

function collectPublishFieldsForOperation(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
): StitchPlanPublishField[] {
  const fields: StitchPlanPublishField[] = [];
  const typeInfo = new TypeInfo(schema);
  const responsePath: string[] = [];
  const visitingFrags = new Set<string>();

  const document: DocumentNode = {
    kind: Kind.DOCUMENT,
    definitions: [operation, ...Object.values(fragments)],
  };

  visit(
    document,
    visitWithTypeInfo(typeInfo, {
      OperationDefinition: {
        enter(node) {
          if (node !== operation) {
            return false;
          }
          return undefined;
        },
      },
      Field: {
        enter(node) {
          const responseKey = node.alias?.value ?? node.name.value;
          responsePath.push(responseKey);
          const fieldDef = typeInfo.getFieldDef();
          if (!fieldDef || node.name.value.startsWith('__')) {
            return undefined;
          }
          const publishes = getDirectiveExtensions<{
            pubsubPublish: { pubsubTopic?: string; selection?: string };
          }>(fieldDef)?.pubsubPublish;
          const parentType = typeInfo.getParentType();
          if (!parentType || !publishes?.length) {
            return undefined;
          }
          for (const pub of publishes) {
            if (!pub?.pubsubTopic) {
              continue;
            }
            fields.push({
              parentTypeName: parentType.name,
              fieldName: node.name.value,
              responsePath: [...responsePath],
              pubsubTopic: pub.pubsubTopic,
              selection: pub.selection,
            });
          }
          return undefined;
        },
        leave() {
          responsePath.pop();
          return undefined;
        },
      },
      FragmentSpread: {
        enter(node) {
          const name = node.name.value;
          if (visitingFrags.has(name) || !fragments[name]) {
            return false;
          }
          visitingFrags.add(name);
          return undefined;
        },
        leave(node) {
          visitingFrags.delete(node.name.value);
          return undefined;
        },
      },
    }),
  );

  return fields;
}

export type PrepareMutationPubSubPublishPlanResult = {
  /** Operation used for hop planning (may include injected key selections). */
  planningOperation: OperationDefinitionNode;
  /** Fragments after optional document inject. */
  planningFragments: Record<string, FragmentDefinitionNode>;
  publish?: StitchPlanPublish;
};

/**
 * For mutation ops with `@pubsubPublish`, collect plan descriptors and inject
 * entity key selections into the planning operation. No-op for other ops.
 */
export function prepareMutationPubSubPublishPlan(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
): PrepareMutationPubSubPublishPlanResult {
  if (operation.operation !== 'mutation') {
    return { planningOperation: operation, planningFragments: fragments };
  }

  const publishFields = collectPublishFieldsForOperation(schema, operation, fragments);
  if (!publishFields.length) {
    return { planningOperation: operation, planningFragments: fragments };
  }

  const entityResolutionMap = buildPubSubEntityResolutionMap(schema);
  const hints = buildPubSubPublishKeyHints(schema, entityResolutionMap);

  const document: DocumentNode = {
    kind: Kind.DOCUMENT,
    definitions: [operation, ...Object.values(fragments)],
  };

  let inject: InjectPubSubPublishKeysResult = {
    document,
    didInject: false,
    keyAliasPrefix: PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
    typenameAlias: PUBSUB_PUBLISH_TYPENAME_ALIAS,
  };

  if (hints.keyedReturnTypes.size || hints.extraFieldsByReturnType.size) {
    inject = injectPubSubPublishKeyFields(document, schema, hints, operation.name?.value);
  }

  let planningOperation = operation;
  let planningFragments = fragments;
  if (inject.didInject) {
    const nextOp = getOperationAST(inject.document, operation.name?.value);
    if (nextOp) {
      planningOperation = nextOp;
    }
    const nextFrags: Record<string, FragmentDefinitionNode> = Object.create(null);
    for (const def of inject.document.definitions) {
      if (def.kind === Kind.FRAGMENT_DEFINITION) {
        nextFrags[def.name.value] = def;
      }
    }
    planningFragments = nextFrags;
  }

  const publish: StitchPlanPublish = {
    fields: publishFields,
    keyAliasPrefix: inject.keyAliasPrefix,
    typenameAlias: inject.typenameAlias,
    didInjectKeys: inject.didInject,
  };

  return { planningOperation, planningFragments, publish };
}
