import {
  buildASTSchema,
  buildSchema,
  execute as graphqlExecute,
  Kind,
  parse,
  print,
  visit,
  type DocumentNode,
  type GraphQLSchema,
} from 'graphql';
import type { SubschemaConfig } from '@graphql-tools/delegate';
import { execute } from '@graphql-tools/executor';
import { mergeTypeDefs } from '@graphql-tools/merge';
import { getBackboneExecutorBySchema, stitchSchemas } from '@graphql-tools/stitch';
import { stitchingDirectives } from '@graphql-tools/stitching-directives';
import type { ExecutionRequest } from '@graphql-tools/utils';
import { composeServices } from '@theguild/federation-composition';
import { getStitchedSchemaFromSupergraphSdl } from '../../../src/supergraph.js';
import { createReadField, ROOT, type DataSet, type Obj, type ReadField } from './data.js';
import { createMetadata, mergeKey, type Metadata } from './metadata.js';
import { SCHEMAS, type SchemaDefinition, type SchemaName } from './schemas/index.js';
import { createSubgraph, type SubgraphRequest } from './subgraph.js';

/** The two ways to run a query through Mesh. */
export const EXECUTORS = ['execute', 'backbone'] as const;
export type ExecutorName = (typeof EXECUTORS)[number];

export interface RunResult {
  data: unknown;
  errors: { message: string; path?: readonly (string | number)[] }[];
}

export interface MeshResult extends RunResult {
  requests: SubgraphRequest[];
  /** What was wrong with the requests, for example a wrong key. */
  mistakes: string[];
}

type Run = (request: ExecutionRequest) => Promise<any>;

export interface World {
  name: SchemaName;
  /** The schema that clients see. Mesh takes no part in building it. */
  publicSchema: GraphQLSchema;
  /** Only for federation schemas. */
  supergraphSdl: string | undefined;
  metadata: Metadata;
  /** Runs a query on one plain schema that has no subgraphs and no query plan. */
  reference(document: DocumentNode, data: DataSet): Promise<RunResult>;
  mesh(executor: ExecutorName, document: DocumentNode, data: DataSet): Promise<MeshResult>;
  /** Runs `run` while the subgraphs answer from this data set, and records what they were sent. */
  withData(data: DataSet, run: () => unknown): Promise<MeshResult>;
  subgraphs: ReadonlyMap<string, Run>;
}

const worlds = new Map<SchemaName, World>();

export function getWorld(name: SchemaName): World {
  let world = worlds.get(name);
  if (!world) {
    world = createWorld(name, SCHEMAS[name]);
    worlds.set(name, world);
  }
  return world;
}

function createWorld(name: SchemaName, definition: SchemaDefinition): World {
  const { directives, subgraphs: sdls } = definition;
  const metadata = createMetadata(sdls);
  const composed = directives === 'federation' ? compose(name, sdls) : undefined;
  const publicSchema = composed ? buildSchema(composed.publicSdl) : mergeSubgraphs(sdls);
  const readField = createReadField(publicSchema, metadata);

  let current: { data: DataSet; requests: SubgraphRequest[]; mistakes: string[] };
  const runs = new Map<string, Run>();
  const subschemas: SubschemaConfig[] = [];
  for (const [subgraph, sdl] of Object.entries(sdls)) {
    const { schema, execute } = createSubgraph(
      subgraph,
      sdl,
      directives,
      publicSchema,
      metadata,
      readField,
    );
    const executor: Run = async request => {
      const query = print(request.document);
      const { data, requests, mistakes } = current;
      requests.push({ subgraph, query, variables: request.variables });
      return execute(request, { data, reportMistake: mistake => mistakes.push(mistake) });
    };
    runs.set(subgraph, executor);
    subschemas.push({ schema, executor, batch: true });
  }

  const schema = composed
    ? getStitchedSchemaFromSupergraphSdl({
        supergraphSdl: composed.supergraphSdl,
        onSubschemaConfig(config) {
          config.executor = runs.get(config.name.toLowerCase());
        },
      })
    : stitchSchemas({
        subschemaConfigTransforms: [stitchingDirectives().stitchingDirectivesTransformer],
        subschemas,
      });

  const world: World = {
    name,
    publicSchema,
    supergraphSdl: composed?.supergraphSdl,
    metadata,
    subgraphs: runs,
    async reference(document, data) {
      return normalize(
        await graphqlExecute({
          schema: publicSchema,
          document,
          variableValues: data.variables,
          fieldResolver: (source: Obj = ROOT, args, _context, { fieldName }) =>
            readWithInputs(readField, metadata, data, source, fieldName, args),
          typeResolver: (value: Obj) => value.__typename,
        }),
      );
    },
    mesh: (executor, document, data) =>
      world.withData(data, () =>
        executor === 'execute'
          ? execute({ schema, document, variableValues: data.variables, contextValue: {} })
          : getBackboneExecutorBySchema(schema)({
              document,
              variables: data.variables,
              context: {},
            }),
      ),
    async withData(data, run) {
      const { requests, mistakes } = (current = { data, requests: [], mistakes: [] });
      try {
        return { ...normalize(await run()), requests, mistakes };
      } catch (error) {
        return { data: null, errors: [{ message: `Threw ${error}` }], requests, mistakes };
      }
    },
  };
  return world;
}

function readWithInputs(
  readField: ReadField,
  metadata: Metadata,
  data: DataSet,
  obj: Obj,
  fieldName: string,
  args: Record<string, unknown>,
): unknown {
  const inputs = metadata.requiredFields(obj.__typename, fieldName);
  const required = inputs.length
    ? Object.fromEntries(inputs.map(input => [input, readField(data, obj, input, {})]))
    : undefined;
  return readField(data, obj, fieldName, args, required);
}

const LINK = /* GraphQL */ `
  extend schema
    @link(
      url: "https://specs.apollo.dev/federation/v2.3"
      import: ["@key", "@shareable", "@external", "@provides", "@requires"]
    )
`;

function compose(name: string, sdls: Readonly<Record<string, string>>) {
  const { supergraphSdl, publicSdl, errors } = composeServices(
    Object.entries(sdls).map(([subgraph, sdl]) => ({
      name: subgraph,
      url: `http://${subgraph}`,
      typeDefs: parse(LINK + sdl),
    })),
  );
  if (!supergraphSdl || !publicSdl) {
    throw new Error(`Cannot compose ${name}: ${errors?.map(e => e.message).join('\n')}`);
  }
  return { supergraphSdl, publicSdl };
}

/** All types of the subgraphs in one schema, without directives and entity lookups. */
function mergeSubgraphs(sdls: Readonly<Record<string, string>>): GraphQLSchema {
  const documents = Object.values(sdls).map(sdl =>
    visit(parse(sdl), {
      FieldDefinition: { enter: field => (mergeKey(field) ? null : undefined) },
      Directive: () => null,
      ObjectTypeDefinition: {
        leave: type => (type.fields?.length ? undefined : null),
      },
    }),
  );
  const merged = mergeTypeDefs(documents);
  return buildASTSchema({
    kind: Kind.DOCUMENT,
    definitions: merged.definitions.filter(d => d.kind !== Kind.SCHEMA_DEFINITION),
  });
}

function normalize(result: any): RunResult {
  return {
    data: result.data == null ? null : JSON.parse(JSON.stringify(result.data)),
    errors: (result.errors ?? []).map((error: any) => ({
      message: error.message,
      path: error.path,
    })),
  };
}
