import { Kind, visit, type FieldDefinitionNode, type GraphQLSchema } from 'graphql';
import { LegacyLogger, Logger } from '@graphql-hive/logger';
import { type YamlConfig } from '@graphql-mesh/types';
import { getInContextSDK, RESOLVE_TO_DIRECTIVE_DEF } from '@graphql-mesh/utils';
import { type SubschemaConfig } from '@graphql-tools/delegate';
import { requestRawResponse } from '@graphql-tools/executor-common';
import { getStitchedSchemaFromSupergraphSdl } from '@graphql-tools/federation';
import { mergeTypeDefs } from '@graphql-tools/merge';
import { getBackboneExecutorBySchema, getStitchingInfo } from '@graphql-tools/stitch';
import { stitchingDirectives } from '@graphql-tools/stitching-directives';
import {
  asArray,
  getDirectiveExtensions,
  getDocumentNodeFromSchema,
  type TypeSource,
} from '@graphql-tools/utils';
import { wrapExecutorWithPubsubPublish } from '../pubsubPublish.js';
import { getRealSubgraphNameMap } from '../realSubgraphNameMap.js';
import type { UnifiedGraphHandlerOpts, UnifiedGraphHandlerResult } from '../unifiedGraphManager.js';
import { assertValidMeshSpecLinks, compareSubgraphNames } from '../utils.js';
import { handleFederationSubschema } from './subgraph.js';

/**
 * @deprecated No-op retained while `@graphql-hive/gateway-runtime` still imports
 * this symbol by name. SCHEMA directives now stay on `schema` directly.
 */
export function restoreExtraDirectives(schema: GraphQLSchema): GraphQLSchema {
  return schema;
}

export function getStitchingDirectivesTransformerForSubschema() {
  const { stitchingDirectivesTransformer } = stitchingDirectives({
    keyDirectiveName: 'stitch__key',
    computedDirectiveName: 'stitch__computed',
    mergeDirectiveName: 'merge',
    canonicalDirectiveName: 'stitch__canonical',
  });
  return stitchingDirectivesTransformer;
}

/**
 * Resolve whether a named subgraph should forward `@defer`.
 * `true` enables all; a record enables by name (`"*"` is the default fallback).
 */
export function isSubgraphDeferEnabled(
  subgraphDefer: boolean | Record<string, boolean> | undefined,
  subgraphName: string | undefined,
): boolean {
  if (subgraphDefer == null) {
    return false;
  }
  if (typeof subgraphDefer === 'boolean') {
    return subgraphDefer;
  }
  if (subgraphName && Object.hasOwn(subgraphDefer, subgraphName)) {
    return subgraphDefer[subgraphName] === true;
  }
  if (Object.hasOwn(subgraphDefer, '*')) {
    return subgraphDefer['*'] === true;
  }
  return false;
}

/**
 * Merge gateway `additionalTypeDefs` that carry `@resolveTo` onto the stitch
 * typeDefs and ensure the `@resolveTo` directive definition is present.
 *
 * All `@resolveTo` hops - including `pubsubTopic` subscriptions - are planned
 * first-class by the stitch backbone from directive extensions. Do not
 * synthesize classic additionalResolvers from `@resolveTo` here.
 */
export function handleResolveToDirectives(typeDefsOpt: TypeSource, additionalTypeDefs: TypeSource) {
  let mergedTypeDefs = mergeTypeDefs([typeDefsOpt, additionalTypeDefs]);
  let resolveToUsed = false;
  let resolveToDirectiveDefined = false;
  visit(mergedTypeDefs, {
    [Kind.DIRECTIVE_DEFINITION](node) {
      if (node.name.value === 'resolveTo') {
        resolveToDirectiveDefined = true;
      }
    },
    [Kind.FIELD_DEFINITION](field) {
      const fieldDirectives = getDirectiveExtensions<{
        resolveTo: YamlConfig.AdditionalStitchingResolverObject;
      }>({ astNode: field });
      if (fieldDirectives?.resolveTo?.length) {
        resolveToUsed = true;
      }
    },
  });
  // when @resolveTo is used in gateway-only additionalTypeDefs but was never composed into
  // the supergraph SDL, the directive definition is absent - inject it so stitchSchemas
  // validation doesn't fail
  if (resolveToUsed && !resolveToDirectiveDefined) {
    mergedTypeDefs = mergeTypeDefs([RESOLVE_TO_DIRECTIVE_DEF, mergedTypeDefs]);
  }
  return mergedTypeDefs;
}

export interface HandleFederationSupergraphResult extends UnifiedGraphHandlerResult {
  getSubschema(subgraphName: string): SubschemaConfig;
  subschemas: SubschemaConfig[];
}

export const handleFederationSupergraph = function ({
  unifiedGraph,
  onSubgraphExecute,
  onDelegateHooks,
  batchDelegateOptions,
  subgraphDefer,
  handleProgressiveOverride,
  additionalTypeDefs: additionalTypeDefsFromConfig = [],
  rawForward,
  additionalResolvers: additionalResolversFromConfig = [],
  // no logger was provided, use a muted logger for consistency across plugin hooks
  log: rootLog = new Logger({ level: false }),
}: UnifiedGraphHandlerOpts): HandleFederationSupergraphResult {
  assertValidMeshSpecLinks(unifiedGraph);
  const additionalTypeDefs = [...asArray(additionalTypeDefsFromConfig)];
  const additionalResolvers = [...asArray(additionalResolversFromConfig)];
  let subschemas: SubschemaConfig[] = [];
  const stitchingDirectivesTransformer = getStitchingDirectivesTransformerForSubschema();
  const realSubgraphNameMap = getRealSubgraphNameMap(unifiedGraph);

  const unifiedGraphDirectives = getDirectiveExtensions(unifiedGraph);

  const executableUnifiedGraph = getStitchedSchemaFromSupergraphSdl({
    supergraphSdl: getDocumentNodeFromSchema(unifiedGraph),
    batchDelegateOptions,
    /**
     * This visits over the subgraph schema to get;
     * - Extra Type Defs and Resolvers (additionalTypeDefs & additionalResolvers)
     * - Transport Entries (transportEntryMap)
     * - Type Merging Configuration for the subgraph (subschemaConfig.merge)
     * - Set the executor for the subschema (subschemaConfig.executor)
     */
    onSubschemaConfig: subschemaConfig => {
      handleFederationSubschema({
        subschemaConfig,
        unifiedGraphDirectives,
        realSubgraphNameMap,
        additionalTypeDefs,
        stitchingDirectivesTransformer,
        onSubgraphExecute,
      });
      if (isSubgraphDeferEnabled(subgraphDefer, subschemaConfig.name)) {
        subschemaConfig.defer = true;
      }
    },
    onStitchingOptions(opts) {
      subschemas = opts.subschemas;
      opts.typeDefs = handleResolveToDirectives(opts.typeDefs, additionalTypeDefs);
      opts.resolvers = additionalResolvers;
      opts.inheritResolversFromInterfaces = true;
    },
    onSubgraphAST(_name, subgraphAST) {
      const liftResolveToAndDropAdditional = (
        typeName: string,
        typeKind: Kind.OBJECT_TYPE_DEFINITION | Kind.INTERFACE_TYPE_DEFINITION,
        fields: readonly FieldDefinitionNode[] | undefined,
      ): FieldDefinitionNode[] | undefined =>
        fields?.filter(fieldNode => {
          const fieldDirectives = getDirectiveExtensions<{
            resolveTo: YamlConfig.AdditionalStitchingResolverObject;
            additionalField: {};
          }>({ astNode: fieldNode });
          const resolveToDirectives = fieldDirectives.resolveTo;
          if (resolveToDirectives?.length) {
            additionalTypeDefs.push({
              kind: Kind.DOCUMENT,
              definitions: [
                {
                  kind: typeKind,
                  name: { kind: Kind.NAME, value: typeName },
                  fields: [fieldNode],
                },
              ],
            });
          }
          const additionalFieldDirectives = fieldDirectives.additionalField;
          if (additionalFieldDirectives?.length) {
            return false;
          }
          return true;
        });
      return visit(subgraphAST, {
        [Kind.OBJECT_TYPE_DEFINITION](node) {
          return {
            ...node,
            fields: liftResolveToAndDropAdditional(
              node.name.value,
              Kind.OBJECT_TYPE_DEFINITION,
              node.fields,
            ),
          };
        },
        // Mirror object handling so interface `@resolveTo` / `@additionalField`
        // on composed SDL are lifted / stripped the same way (Node.self e2e).
        [Kind.INTERFACE_TYPE_DEFINITION](node) {
          return {
            ...node,
            fields: liftResolveToAndDropAdditional(
              node.name.value,
              Kind.INTERFACE_TYPE_DEFINITION,
              node.fields,
            ),
          };
        },
      });
    },
    handleProgressiveOverride,
  });
  const inContextSDK = getInContextSDK(
    executableUnifiedGraph,
    // @ts-expect-error Legacy Mesh RawSource is not compatible with new Mesh
    subschemas,
    LegacyLogger.from(rootLog),
    onDelegateHooks || [],
  );
  function getSubschema(subgraphName: string): SubschemaConfig {
    const subgraph = subschemas.find(s => s.name && compareSubgraphNames(s.name, subgraphName));
    if (!subgraph) {
      throw new Error(`Subgraph ${subgraphName} not found`);
    }
    return subgraph;
  }
  // @pubsubPublish: attach STITCH_PUBLISH_RESULT; plan/execute owns inject,
  // publish, and strip. Do not mapSchema Mutation fields.
  // getBackboneExecutorBySchema is memoize1 and always returns an Executor.
  const backbone = getBackboneExecutorBySchema(executableUnifiedGraph);
  const executor = wrapExecutorWithPubsubPublish(
    executableUnifiedGraph,
    rawForward &&
      !additionalResolvers.length &&
      !executableUnifiedGraph.getDirective('pubsubPublish')
      ? request => backbone(requestRawResponse({ ...request }))
      : backbone,
  );

  return {
    unifiedGraph: executableUnifiedGraph,
    executor,
    inContextSDK,
    getSubgraphSchema(subgraphName) {
      const subschema = getSubschema(subgraphName);
      return subschema.schema;
    },
    getSubschema,
    subschemas,
    get overrideLabels() {
      return getStitchingInfo(executableUnifiedGraph)?.overrideLabels;
    },
  };
};
