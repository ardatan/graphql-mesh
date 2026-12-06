import type { GraphQLSchema } from 'graphql';
import { buildSchema } from 'graphql';
import { type Logger } from '@graphql-hive/logger';
import type { PubSub } from '@graphql-hive/pubsub';
import type { StoreProxy } from '@graphql-mesh/store';
import { PredefinedProxyOptions } from '@graphql-mesh/store';
import type {
  GetMeshSourcePayload,
  ImportFn,
  MeshFetch,
  MeshHandler,
  MeshHandlerOptions,
  MeshSource,
  YamlConfig,
} from '@graphql-mesh/types';
import {
  loadFromModuleExportExpression,
  processPubSubOperationDirectives,
  readFileOrUrl,
} from '@graphql-mesh/utils';
import {
  loadNonExecutableGraphQLSchemaFromJSONSchemas,
  processDirectives,
} from '@omnigraph/json-schema';
import { resolveScalarMap } from './resolveScalarMap.js';

export default class JsonSchemaHandler implements MeshHandler {
  private name: string;
  private config: YamlConfig.Handler['jsonSchema'];
  private schemaWithAnnotationsProxy: StoreProxy<GraphQLSchema>;
  private baseDir: string;
  private log: Logger;
  private fetchFn: MeshFetch;
  private pubsub: PubSub;
  private importFn: ImportFn;

  constructor({
    name,
    config,
    baseDir,
    store,
    pubsub,
    log,
    importFn,
  }: MeshHandlerOptions<YamlConfig.Handler['jsonSchema']>) {
    this.name = name;
    this.config = config;
    this.baseDir = baseDir;
    this.schemaWithAnnotationsProxy = store.proxy(
      'schemaWithAnnotations',
      PredefinedProxyOptions.GraphQLSchemaWithDiffing,
    );
    this.pubsub = pubsub;
    this.log = log;
    this.importFn = importFn;
    if ('bundlePath' in config || 'bundleHeaders' in config) {
      throw new Error(
        `JSON Schema bundles are no longer available! You can directly use the generated SDL in \`source\` instead\nSee: https://the-guild.dev/graphql/mesh/docs/handlers/openapi#loading-the-sources-from-a-cdn-like-graphql-hive-or-schema-registry`,
      );
    }
  }

  async getNonExecutableSchema() {
    if (this.config.source) {
      this.log.info(`Fetching GraphQL Schema with annotations`);
      const sdl = await readFileOrUrl<string>(this.config.source, {
        allowUnknownExtensions: true,
        cwd: this.baseDir,
        fetch: this.fetchFn,
        importFn: this.importFn,
        log: this.log,
        headers: this.config.schemaHeaders,
      });
      return buildSchema(sdl, {
        assumeValidSDL: true,
        assumeValid: true,
      });
    }
    // YAML: `{ id: ID, date: Date }` (type-name strings resolved here). Optional
    // module path still works for custom scalar instances (`scalarMap: ./map.ts`).
    const rawScalarMap = await loadFromModuleExportExpression(this.config.scalarMap, {
      cwd: this.baseDir,
      importFn: this.importFn,
      defaultExportName: 'default',
    });
    const scalarMap = resolveScalarMap(rawScalarMap);
    return this.schemaWithAnnotationsProxy.getWithSet(() => {
      this.log.info(`Generating GraphQL schema from JSON Schemas`);
      return loadNonExecutableGraphQLSchemaFromJSONSchemas(this.name, {
        ...this.config,
        scalarMap,
        operations: this.config.operations as any,
        cwd: this.baseDir,
        fetch: this.fetchFn,
        log: this.log,
        pubsub: this.pubsub,
      });
    });
  }

  async getMeshSource({ fetchFn }: GetMeshSourcePayload): Promise<MeshSource> {
    this.fetchFn = fetchFn;
    this.log.debug('Getting the schema with annotations');
    const nonExecutableSchema = await this.getNonExecutableSchema();
    this.log.info(`Processing annotations for the execution layer`);
    const schemaWithDirectives = processPubSubOperationDirectives(
      processDirectives(nonExecutableSchema, {
        ...this.config,
        log: this.log,
        globalFetch: fetchFn,
      }),
      this.pubsub,
    );
    return {
      schema: schemaWithDirectives,
    };
  }
}
