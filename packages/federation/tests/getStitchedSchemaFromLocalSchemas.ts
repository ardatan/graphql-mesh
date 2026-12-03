import { GraphQLSchema } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { getDocumentNodeFromSchema } from '@graphql-tools/utils';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { composeServices } from '@theguild/federation-composition';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import { getStitchedSchemaFromSupergraphSdl } from '../src/supergraph';
import type { ProgressiveOverrideHandler } from '../src/utils';
import { composeLocalSchemasWithApollo } from './helpers';

function kebabCase(value: string): string {
  return value
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .replace(/[_\s]+/g, '-')
    .toLowerCase();
}

export interface LocalSchemaItem {
  name: string;
  schema: GraphQLSchema;
}

export async function getStitchedSchemaFromLocalSchemas({
  localSchemas,
  onSubgraphExecute,
  composeWith = 'apollo',
  ignoreRules,
  handleProgressiveOverride,
  onStitchingOptions,
}: {
  localSchemas: Record<string, GraphQLSchema>;
  onSubgraphExecute?: (
    subgraph: string,
    executionRequest: ExecutionRequest,
    result: ExecutionResult | AsyncIterable<ExecutionResult>,
  ) => void;
  composeWith?: 'apollo' | 'guild';
  ignoreRules?: string[];
  handleProgressiveOverride?: ProgressiveOverrideHandler;
  onStitchingOptions?: Parameters<
    typeof getStitchedSchemaFromSupergraphSdl
  >[0]['onStitchingOptions'];
}): Promise<GraphQLSchema> {
  let supergraphSdl: string;
  if (composeWith === 'apollo') {
    supergraphSdl = await composeLocalSchemasWithApollo(
      Object.entries(localSchemas).map(([name, schema]) => ({
        name,
        schema,
        url: `http://localhost/${name}`,
      })),
    );
  } else if (composeWith === 'guild') {
    const result = composeServices(
      Object.entries(localSchemas).map(([name, schema]) => ({
        name,
        typeDefs: getDocumentNodeFromSchema(schema),
        url: `http://localhost/${name}`,
      })),
      { disableValidationRules: ignoreRules },
    );
    result.errors?.forEach(error => {
      console.error(error);
    });
    if (!result.supergraphSdl) {
      throw new Error('Failed to compose services');
    }
    supergraphSdl = result.supergraphSdl;
  } else {
    throw new Error(`Unknown composeWith ${composeWith}`);
  }
  function createTracedExecutor(name: string, schema: GraphQLSchema) {
    const executor = createDefaultExecutor(schema);
    return function tracedExecutor(request: ExecutionRequest) {
      return handleMaybePromise(
        () => executor(request),
        result => {
          onSubgraphExecute?.(name, request, result);
          return result;
        },
      );
    };
  }
  return getStitchedSchemaFromSupergraphSdl({
    supergraphSdl,
    onSubschemaConfig(subschemaConfig) {
      const [name, localSchema] =
        Object.entries(localSchemas).find(
          ([key]) => kebabCase(key) === kebabCase(subschemaConfig.name),
        ) || [];
      if (name && localSchema) {
        subschemaConfig.executor = createTracedExecutor(name, localSchema);
      } else {
        throw new Error(`Unknown subgraph ${subschemaConfig.name}`);
      }
    },
    handleProgressiveOverride,
    onStitchingOptions,
  });
}
