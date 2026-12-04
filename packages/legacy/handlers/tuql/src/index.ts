import type { GraphQLSchema } from 'graphql';
import { path } from '@graphql-mesh/cross-helpers';
import type { MeshHandler, MeshHandlerOptions, MeshSource, YamlConfig } from '@graphql-mesh/types';

function loadSchemaFromSQLite(config: YamlConfig.TuqlHandler, baseDir: string) {
  const tuql$ = import('tuql').catch(e => {
    console.error(e);
    throw new Error(
      'Cannot import `tuql` packages necessary for SQLite data source. Have you installed it?',
    );
  });
  const cwd = baseDir || globalThis.process?.cwd?.();
  if (config.infile != null) {
    const absolutePath = path.isAbsolute(config.infile)
      ? config.infile
      : path.join(cwd, config.infile);
    return tuql$.then(tuql => tuql.buildSchemaFromInfile(absolutePath) as Promise<GraphQLSchema>);
  }
  if (config.db != null) {
    const absolutePath = path.isAbsolute(config.db) ? config.db : path.join(cwd, config.db);
    return tuql$.then(tuql => tuql.buildSchemaFromDatabase(absolutePath) as Promise<GraphQLSchema>);
  }
  throw new Error('Invalid options');
}

export default class TuqlHandler implements MeshHandler {
  private config: YamlConfig.TuqlHandler;
  private baseDir: string;
  constructor({ config, baseDir }: MeshHandlerOptions<YamlConfig.TuqlHandler>) {
    this.config = config;
    this.baseDir = baseDir;
  }

  async getMeshSource(): Promise<MeshSource> {
    const schema = await loadSchemaFromSQLite(this.config, this.baseDir);
    return {
      schema,
    };
  }
}
