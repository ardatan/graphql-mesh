import {
  buildSchema,
  Kind,
  parse,
  print,
  visit,
  type DocumentNode,
  type GraphQLSchema,
  type ObjectTypeDefinitionNode,
} from 'graphql';
import { type Logger } from '@graphql-hive/logger';
import {
  composeAnnotatedSubgraphs,
  getAnnotatedSubgraphs,
  type SubgraphConfig,
} from '@graphql-mesh/fusion-composition';
import { parseWithCache } from '@graphql-mesh/utils';
import { CodeFileLoader } from '@graphql-tools/code-file-loader';
import { GraphQLFileLoader } from '@graphql-tools/graphql-file-loader';
import { loadTypedefs } from '@graphql-tools/load';
import { mergeSchemas } from '@graphql-tools/schema';
import { getDocumentNodeFromSchema, printSchemaWithDirectives } from '@graphql-tools/utils';
import type { ServiceDefinition } from '@theguild/federation-composition';
import { fetch as defaultFetch } from '@whatwg-node/fetch';
import { resolveSubgraphName, resolveSubgraphSchema } from './resolveSubgraphSchema.js';
import type { LoaderContext, MeshComposeCLIConfig } from './types.js';

const isDebug = ['1', 'y', 'yes', 't', 'true'].includes(String(globalThis.process?.env?.DEBUG));

export interface ComposedResult {
  supergraphSdl: string;
  subgraphs: ServiceDefinition[];
}

export async function getComposedSchemaFromConfig(
  config: MeshComposeCLIConfig,
  log: Logger,
): Promise<string> {
  const { supergraphSdl } = await getComposedResultFromConfig(config, log);
  return supergraphSdl;
}

async function loadSubgraphConfigs(
  config: MeshComposeCLIConfig,
  log: Logger,
): Promise<SubgraphConfig[]> {
  const ctx: LoaderContext = {
    fetch: config.fetch || defaultFetch,
    cwd: config.cwd || globalThis.process?.cwd?.(),
    log,
  };
  return Promise.all(
    config.subgraphs.map(async subgraphCLIConfig => {
      let subgraphName: string;
      if ('schema' in subgraphCLIConfig && subgraphCLIConfig.schema != null) {
        const label = subgraphCLIConfig.name ?? '<unnamed>';
        const subgraphLog = log.child({ subgraph: label });
        subgraphLog.debug(`Loading subgraph`);
        try {
          const resolved = await resolveSubgraphSchema(ctx, {
            subgraphName: subgraphCLIConfig.name,
            schema: subgraphCLIConfig.schema,
            transport: subgraphCLIConfig.transport,
          });
          return {
            name: resolved.name,
            schema: resolved.schema,
            transforms: subgraphCLIConfig.transforms,
            url: subgraphCLIConfig.routingUrl || undefined,
          };
        } catch (e) {
          if (isDebug) {
            subgraphLog.error(`Failed to load subgraph`, e);
          } else {
            subgraphLog.error(e instanceof Error ? e.message : String(e));
            subgraphLog.error(`Failed to load subgraph`);
          }
          globalThis.process?.exit(1);
        }
      }
      const loaded = subgraphCLIConfig.sourceHandler(ctx);
      const label = loaded.name ?? '<unnamed>';
      const subgraphLog = log.child({ subgraph: label });
      subgraphLog.debug(`Loading subgraph`);
      let subgraphSchema: GraphQLSchema;
      try {
        subgraphSchema = await loaded.schema$;
        subgraphName = resolveSubgraphName(subgraphSchema, loaded.name);
      } catch (e) {
        if (isDebug) {
          subgraphLog.error(`Failed to load subgraph`, e);
        } else {
          subgraphLog.error(e instanceof Error ? e.message : String(e));
          subgraphLog.error(`Failed to load subgraph`);
        }
        globalThis.process?.exit(1);
      }
      return {
        name: subgraphName,
        schema: subgraphSchema,
        transforms: subgraphCLIConfig.transforms,
        url: subgraphCLIConfig.routingUrl || undefined,
      };
    }),
  );
}

/**
 * Returns the SDL of every subgraph in the config keyed by subgraph name,
 * each annotated with `@transport` so it can be published on its own.
 */
export async function getSubgraphSdlsFromConfig(
  config: MeshComposeCLIConfig,
  log: Logger,
): Promise<Map<string, string>> {
  const subgraphConfigs = await loadSubgraphConfigs(config, log);
  const annotatedSubgraphs = getAnnotatedSubgraphs(subgraphConfigs, {
    ignoreSemanticConventions: config.ignoreSemanticConventions,
    alwaysAddTransportDirective: true,
  });
  const sdls = new Map<string, string>();
  for (const subgraph of annotatedSubgraphs) {
    if (sdls.has(subgraph.name)) {
      throw new Error(
        `Duplicate subgraph name "${subgraph.name}": every subgraph must resolve to a unique name`,
      );
    }
    sdls.set(subgraph.name, print(subgraph.typeDefs));
  }
  return sdls;
}

export async function getComposedResultFromConfig(
  config: MeshComposeCLIConfig,
  log: Logger,
): Promise<ComposedResult> {
  const subgraphConfigsForComposition = await loadSubgraphConfigs(config, log);

  let additionalTypeDefs: DocumentNode[] | undefined;
  if (config.additionalTypeDefs != null) {
    let additionalFieldDirectiveUsed = false;
    if (typeof config.additionalTypeDefs === 'string' && config.additionalTypeDefs?.includes(' ')) {
      try {
        additionalTypeDefs = [parseWithCache(config.additionalTypeDefs)];
      } catch (e) {
        log.error(`Failed to parse additional type definitions: ${e.message || e}`);
        globalThis.process?.exit(1);
      }
    } else {
      const result = await loadTypedefs(config.additionalTypeDefs, {
        noLocation: true,
        assumeValid: true,
        assumeValidSDL: true,
        loaders: [new CodeFileLoader(), new GraphQLFileLoader()],
      });
      additionalTypeDefs = result.map(
        source =>
          source.document ||
          parseWithCache(source.rawSDL || printSchemaWithDirectives(source.schema)),
      );
    }
    additionalTypeDefs = additionalTypeDefs.map(doc =>
      visit(doc, {
        [Kind.FIELD_DEFINITION](node) {
          additionalFieldDirectiveUsed = true;
          return {
            ...node,
            directives: [
              ...(node.directives || []),
              {
                kind: Kind.DIRECTIVE,
                name: { kind: Kind.NAME, value: 'additionalField' },
              },
            ],
          };
        },
      }),
    );
    if (additionalFieldDirectiveUsed) {
      additionalTypeDefs.unshift(
        parse(/* GraphQL */ `
          directive @additionalField on FIELD_DEFINITION
        `),
      );
    }
  }
  const annotatedSubgraphs = getAnnotatedSubgraphs(subgraphConfigsForComposition, {
    ignoreSemanticConventions: config.ignoreSemanticConventions,
    alwaysAddTransportDirective: config.subgraph != null,
  });
  if (config.subgraph) {
    const subgraph = annotatedSubgraphs.find(sg => sg.name === config.subgraph);
    if (!subgraph) {
      log.error(`Subgraph ${config.subgraph} not found`);
      globalThis.process?.exit(1);
    }
    return {
      supergraphSdl: print(subgraph.typeDefs),
      subgraphs: annotatedSubgraphs,
    };
  }
  // `additionalTypeDefs` are merged into the supergraph after composition and may replace
  // subgraph directive applications, so the supergraph is validated once after that merge.
  const result = composeAnnotatedSubgraphs(annotatedSubgraphs, {
    skipSupergraphValidation: config.additionalTypeDefs != null,
  });
  if (result.errors?.length) {
    log.error(`Failed to compose subgraphs`);
    for (const error of result.errors) {
      if (isDebug) {
        log.error(error instanceof Error ? error.stack || error.message : String(error));
      } else {
        log.error(error instanceof Error ? error.message : String(error));
      }
    }
    globalThis.process?.exit(1);
  }
  if (!result.supergraphSdl) {
    log.error(`Unknown error: Supergraph is empty`);
    globalThis.process?.exit(1);
  }
  let composedSchema: GraphQLSchema;
  // Cross-subgraph HATEOAS uses Connectors entity stubs + `@connect(entity: true)` -
  // not Mesh `@resolveTo` / futureAdditions.
  if (additionalTypeDefs?.length /* TODO || config.transforms?.length */) {
    composedSchema ||= buildSchema(result.supergraphSdl, {
      noLocation: true,
      assumeValid: true,
      assumeValidSDL: true,
    });
    if (additionalTypeDefs?.length) {
      const originalComposedSchema = composedSchema;
      composedSchema = mergeSchemas({
        schemas: [composedSchema],
        typeDefs: additionalTypeDefs,
        assumeValid: true,
        assumeValidSDL: true,
      });
      // Fix extra additionalField annotations
      if (composedSchema.getDirective('additionalField')) {
        let composedSchemaAST = getDocumentNodeFromSchema(composedSchema);
        composedSchemaAST = visit(composedSchemaAST, {
          [Kind.FIELD_DEFINITION](node, __key, __parent, __path, ancestors) {
            const directiveNames = node.directives?.map(directive => directive.name.value);
            if (directiveNames.includes('additionalField')) {
              if (
                directiveNames.includes('join__field') ||
                directiveNames.includes('source') ||
                directiveNames.includes('meshSource')
              ) {
                return {
                  ...node,
                  directives: node.directives?.filter(
                    directive => directive.name.value !== 'additionalField',
                  ),
                };
              }
              const typeInAncestor = [...ancestors]
                .reverse()
                .find(
                  ancestor =>
                    !Array.isArray(ancestor) &&
                    ancestor != null &&
                    typeof ancestor === 'object' &&
                    'kind' in ancestor,
                ) as ObjectTypeDefinitionNode;
              if (typeInAncestor) {
                const typeInOriginalSchema = originalComposedSchema.getType(
                  typeInAncestor.name.value,
                );
                if (typeInOriginalSchema && 'getFields' in typeInOriginalSchema) {
                  const field = typeInOriginalSchema.getFields()[node.name.value];
                  if (field) {
                    return {
                      ...node,
                      directives: node.directives?.filter(
                        directive => directive.name.value !== 'additionalField',
                      ),
                    };
                  }
                }
              }
            }
          },
        });
        return {
          supergraphSdl: print(composedSchemaAST),
          subgraphs: annotatedSubgraphs,
        };
      }
    }
    /* TODO
    if (config.transforms?.length) {
      log.info('Applying transforms');
      for (const transform of config.transforms) {
        composedSchema = transform(composedSchema);
      }
    }
    */
    return {
      supergraphSdl: printSchemaWithDirectives(composedSchema),
      subgraphs: annotatedSubgraphs,
    };
  }
  return {
    supergraphSdl: result.supergraphSdl,
    subgraphs: annotatedSubgraphs,
  };
}
