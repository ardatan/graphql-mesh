import { Logger } from '@graphql-hive/logger';
import { processDirectives } from '@graphql-mesh/transport-connect';
import { processPubSubOperationDirectives } from '@graphql-mesh/utils';
import { fetch } from '@whatwg-node/fetch';
import { getDereferencedJSONSchemaFromOperations } from './getDereferencedJSONSchemaFromOperations.js';
import { getGraphQLSchemaFromDereferencedJSONSchema } from './getGraphQLSchemaFromDereferencedJSONSchema.js';
import type { JSONSchemaLoaderOptions } from './types.js';

export async function loadNonExecutableGraphQLSchemaFromJSONSchemas(
  name: string,
  options: JSONSchemaLoaderOptions,
) {
  // Jest: silence default console logger (passthrough / compose noise dominates CI time).
  options.log =
    options.log ||
    new Logger({
      prefix: name,
      ...(process.env.JEST ? { level: false as const } : {}),
    });
  options.cwd = options.cwd || globalThis.process?.cwd?.();
  const fullyDeferencedSchema = await getDereferencedJSONSchemaFromOperations({
    operations: options.operations,
    operationHeaders: typeof options.operationHeaders === 'object' ? options.operationHeaders : {},
    queryParams: options.queryParams,
    endpoint: options.endpoint,
    cwd: options.cwd,
    log: options.log,
    fetchFn: options.fetch,
    schemaHeaders: options.schemaHeaders,
    ignoreErrorResponses: options.ignoreErrorResponses,
  });
  return getGraphQLSchemaFromDereferencedJSONSchema(name, {
    fullyDeferencedSchema,
    log: options.log,
    operations: options.operations,
    operationHeaders: options.operationHeaders,
    endpoint: options.endpoint,
    queryParams: options.queryParams,
    queryStringOptions: options.queryStringOptions,
    getScalarForFormat: options.getScalarForFormat,
    scalarMap: options.scalarMap,
    handlerName: options.handlerName,
    connectSelection: options.connectSelection,
  });
}

export async function loadGraphQLSchemaFromJSONSchemas(
  name: string,
  options: JSONSchemaLoaderOptions,
) {
  const graphqlSchema = await loadNonExecutableGraphQLSchemaFromJSONSchemas(name, options);
  return processPubSubOperationDirectives(
    processDirectives(graphqlSchema, {
      ...options,
      operationHeaders:
        typeof options.operationHeaders === 'object' ? options.operationHeaders : {},
      globalFetch: options.fetch || fetch,
      log: options.log,
    }),
    options.pubsub,
  );
}
