/* eslint-disable import/no-nodejs-modules */
import { pathToFileURL } from 'node:url';
import { fs, path as pathModule } from '@graphql-mesh/cross-helpers';
import { writeSupergraphThenGenerate } from '../src/commands/write-supergraph-artifacts';
import { validateConfig } from '../src/config';
import { DEFAULT_CLI_PARAMS, graphqlMesh } from '../src/index';

describe('validateConfig (merger aliases)', () => {
  it.each([
    'bare',
    'stitching',
    '@graphql-mesh/merger-bare',
    '@graphql-mesh/merger-stitching',
    'federation',
  ])('accepts merger "%s" under the JSON config schema', merger => {
    expect(() =>
      validateConfig({ merger, sources: [] }, '.meshrc.yml', 'test', true),
    ).not.toThrow();
  });
});

describe('writeSupergraphThenGenerate (dev artifacts ordering)', () => {
  it('generates only after the supergraph write finished and adds the import when it succeeded', async () => {
    const events: string[] = [];
    let release!: () => void;
    const writeGate = new Promise<void>(resolve => (release = resolve));
    const result = writeSupergraphThenGenerate({
      write: async () => {
        await writeGate;
        events.push('write-done');
        return '/tmp/supergraph.graphql';
      },
      generate: async wroteSupergraph => {
        events.push(`generate:${wroteSupergraph}`);
        return 'generated';
      },
      onWriteError: () => events.push('write-error'),
    });
    await new Promise(resolve => setTimeout(resolve, 10));
    expect(events).toEqual([]);
    release();
    await expect(result).resolves.toBe('generated');
    expect(events).toEqual(['write-done', 'generate:true']);
  });

  it('still generates without the supergraph import when the write fails', async () => {
    const errors: unknown[] = [];
    const generate = jest.fn(async (wroteSupergraph: boolean) => wroteSupergraph);
    await writeSupergraphThenGenerate({
      write: async () => {
        throw new Error('disk full');
      },
      generate,
      onWriteError: e => errors.push(e),
    });
    expect(errors).toHaveLength(1);
    expect(generate).toHaveBeenCalledWith(false);
  });

  it('does not add the supergraph import when there is no supergraph to write', async () => {
    const generate = jest.fn(async (wroteSupergraph: boolean) => wroteSupergraph);
    await writeSupergraphThenGenerate({
      write: async () => undefined,
      generate,
      onWriteError: () => {},
    });
    expect(generate).toHaveBeenCalledWith(false);
  });
});

describe('runtime', () => {
  describe('build', () => {
    const generatedMeshConfiguration = '.mesh';

    it('Should replace the `.ts` extension of a config file in the built Mesh index file for the `.js` extension', async () => {
      const tsConfigFolder = 'ts-config';
      await graphqlMesh(DEFAULT_CLI_PARAMS, [
        'build',
        `--dir=${pathModule.resolve(__dirname, tsConfigFolder)}`,
      ]);

      const meshConfigPath = pathModule.resolve(
        __dirname,
        tsConfigFolder,
        generatedMeshConfiguration,
        'index.ts',
      );
      const builtMesh = (await fs.promises.readFile(meshConfigPath)).toString();

      // Check that the import of the main Mesh module has replaced the extension
      expect(builtMesh).toMatch(/import\(".*\/\.meshrc.js"\)/);

      // Case should stay the same
      expect(builtMesh).toMatch(/case "\.meshrc.ts":/);
    });

    it('Should clear meshInstance$ on failure so subsequent calls retry', async () => {
      const tsConfigFolder = 'ts-config';
      await graphqlMesh(DEFAULT_CLI_PARAMS, [
        'build',
        `--dir=${pathModule.resolve(__dirname, tsConfigFolder)}`,
      ]);

      const meshConfigPath = pathModule.resolve(
        __dirname,
        tsConfigFolder,
        generatedMeshConfiguration,
        'index.ts',
      );
      const builtMesh = (await fs.promises.readFile(meshConfigPath)).toString();

      // The catch must reset meshInstance$ so a failed build doesn't get permanently cached
      expect(builtMesh).toMatch(/\.catch\(/);
      expect(builtMesh).toMatch(/meshInstance\$\s*=\s*undefined/);
    });

    it('Should keep the `.js` extension of a config file in the built Mesh index file', async () => {
      const jsConfigFolder = 'js-config';
      await graphqlMesh(DEFAULT_CLI_PARAMS, [
        'build',
        `--dir=${pathModule.resolve(__dirname, jsConfigFolder)}`,
      ]);

      const meshConfigPath = pathModule.resolve(
        __dirname,
        jsConfigFolder,
        generatedMeshConfiguration,
        'index.ts',
      );
      const builtMesh = (await fs.promises.readFile(meshConfigPath)).toString();

      // Check that the import of the main Mesh module has kept the file's extension
      expect(builtMesh).toMatch(/import\(".*\/\.meshrc.js"\)/);

      // Check that the reference to the relative module in the "importFn" function has kept the file's extension
      expect(builtMesh).toMatch(/case "\.meshrc.js":/);
    });

    it('should include renderGraphiQL import and usage in generated artifacts when playground.offline is true', async () => {
      const configFolder = 'playground-offline-config';
      await graphqlMesh(DEFAULT_CLI_PARAMS, [
        'build',
        `--dir=${pathModule.resolve(__dirname, configFolder)}`,
      ]);

      const meshConfigPath = pathModule.resolve(
        __dirname,
        configFolder,
        generatedMeshConfiguration,
        'index.ts',
      );
      const builtMesh = (await fs.promises.readFile(meshConfigPath)).toString();

      // The generated artifact must import renderGraphiQL from @graphql-yoga/render-graphiql
      expect(builtMesh).toMatch(
        /import\s+\{[^}]*renderGraphiQL[^}]*\}\s+from\s+'@graphql-yoga\/render-graphiql'/,
      );
      // And pass it to createMeshHTTPHandler
      expect(builtMesh).toMatch(/renderGraphiQL,/);
    });

    it('should not include renderGraphiQL import in generated artifacts when playground.offline is not set', async () => {
      const tsConfigFolder = 'ts-config';
      await graphqlMesh(DEFAULT_CLI_PARAMS, [
        'build',
        `--dir=${pathModule.resolve(__dirname, tsConfigFolder)}`,
      ]);

      const meshConfigPath = pathModule.resolve(
        __dirname,
        tsConfigFolder,
        generatedMeshConfiguration,
        'index.ts',
      );
      const builtMesh = (await fs.promises.readFile(meshConfigPath)).toString();

      // renderGraphiQL should not be present in regular (non-offline-playground) artifacts
      expect(builtMesh).not.toMatch(/@graphql-yoga\/render-graphiql/);
    });

    it('writes under-the-hood supergraph.graphql.ts (and .graphql) for multi-source builds', async () => {
      const configFolder = 'multi-source-config';
      await graphqlMesh(DEFAULT_CLI_PARAMS, [
        'build',
        `--dir=${pathModule.resolve(__dirname, configFolder)}`,
      ]);

      const artifactsDir = pathModule.resolve(__dirname, configFolder, generatedMeshConfiguration);
      const supergraphGraphql = await fs.promises.readFile(
        pathModule.join(artifactsDir, 'supergraph.graphql'),
        'utf8',
      );
      const supergraphGraphqlTs = await fs.promises.readFile(
        pathModule.join(artifactsDir, 'supergraph.graphql.ts'),
        'utf8',
      );
      const supergraphGraphqlJs = await fs.promises.readFile(
        pathModule.join(artifactsDir, 'supergraph.graphql.js'),
        'utf8',
      );

      expect(supergraphGraphql).toContain('join__Graph');
      expect(supergraphGraphql).not.toContain('mesh://legacy/');
      expect(supergraphGraphqlTs).toMatch(/export default \/\*\s*GraphQL\s*\*\/ `/);
      expect(supergraphGraphqlTs).toContain('join__Graph');
      expect(supergraphGraphqlTs).not.toContain('createBuiltHiveGateway');
      expect(supergraphGraphqlTs).not.toContain('createGatewayRuntime');
      expect(supergraphGraphqlTs).not.toContain('export const supergraphSdl');
      expect(supergraphGraphqlJs).toMatch(/export default \/\*\s*GraphQL\s*\*\/ `/);
      expect(supergraphGraphqlJs).toContain('join__Graph');

      const indexPath = pathModule.join(artifactsDir, 'index.ts');
      const builtMesh = await fs.promises.readFile(indexPath, 'utf8');
      // Must import the loadable JS module and pass it into the merger so runtime skips re-compose.
      expect(builtMesh).toContain(`import supergraph from './supergraph.graphql.js'`);
      expect(builtMesh).not.toContain(`import supergraph from './supergraph.graphql';`);
      expect(builtMesh).toContain(
        "supergraphSdl: typeof supergraph === 'string' ? supergraph : undefined",
      );
      expect(builtMesh).toContain('createMeshHTTPHandler');
      expect(builtMesh).not.toContain('createBuiltHiveGateway');

      // Runtime resolution outside Jest's VM (jiti + native ESM deps need a real Node process).
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const execFileAsync = promisify(execFile);
      const { stdout } = await execFileAsync(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
            import { createJiti } from 'jiti';
            const jiti = createJiti('', { interopDefault: true });
            const sg = await jiti.import(${JSON.stringify(
              pathModule.join(artifactsDir, 'supergraph.graphql.js'),
            )}, { default: true });
            if (typeof sg !== 'string' || !sg.includes('join__Graph')) {
              throw new Error('supergraph.graphql.js did not load as SDL string');
            }
            const mod = await jiti.import(${JSON.stringify(indexPath)});
            if (typeof mod.createBuiltMeshHTTPHandler !== 'function') {
              throw new Error('generated index missing createBuiltMeshHTTPHandler');
            }
            if (typeof mod.getBuiltMesh !== 'function') {
              throw new Error('generated index missing getBuiltMesh');
            }
            console.log('LOADED_OK');
          `,
        ],
        { cwd: pathModule.resolve(__dirname, '../../..') },
      );
      expect(stdout).toContain('LOADED_OK');
    });

    it('keeps an ESM-loadable supergraph module next to index.mjs in the dual esm+cjs output', async () => {
      const configFolder = 'multi-source-config';
      await graphqlMesh(DEFAULT_CLI_PARAMS, [
        'build',
        `--dir=${pathModule.resolve(__dirname, configFolder)}`,
        '--fileType=json',
      ]);

      const artifactsDir = pathModule.resolve(__dirname, configFolder, generatedMeshConfiguration);
      const readArtifact = (name: string) =>
        fs.promises.readFile(pathModule.join(artifactsDir, name), 'utf8');

      const indexMjs = await readArtifact('index.mjs');
      const indexJs = await readArtifact('index.js');
      // The CJS job rewrites supergraph.graphql.js as CommonJS, so the ESM output must not share it.
      expect(indexMjs).toContain(`from './supergraph.graphql.mjs'`);
      expect(indexMjs).not.toContain(`from './supergraph.graphql.js'`);
      expect(indexJs).toContain('supergraph.graphql.js');
      expect(await readArtifact('supergraph.graphql.mjs')).toMatch(
        /export default \/\*\s*GraphQL\s*\*\/ `/,
      );
      expect(await readArtifact('supergraph.graphql.js')).toContain('exports.default');

      // Native ESM load of the real generated `index.mjs` must receive the SDL string from
      // `./supergraph.graphql.mjs` (not a CJS exports object) and hand it to FederationMerger.
      const { execFile } = await import('node:child_process');
      const { promisify } = await import('node:util');
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [
          '--input-type=module',
          '-e',
          `
            const sgModule = await import(${JSON.stringify(
              pathToFileURL(pathModule.join(artifactsDir, 'supergraph.graphql.mjs')).href,
            )});
            if (typeof sgModule.default !== 'string' || !sgModule.default.includes('join__Graph')) {
              throw new Error('supergraph.graphql.mjs default export is not the SDL string');
            }
            const mod = await import(${JSON.stringify(
              pathToFileURL(pathModule.join(artifactsDir, 'index.mjs')).href,
            )});
            const meshOptions = await mod.getMeshOptions();
            const mergerSdl = meshOptions.merger?.supergraphSdl;
            if (typeof mergerSdl !== 'string' || !mergerSdl.includes('join__Graph')) {
              throw new Error('index.mjs did not pass the supergraph SDL string into the merger');
            }
            const mesh = await mod.getBuiltMesh();
            if (mesh.supergraphSdl !== mergerSdl) {
              throw new Error('getBuiltMesh did not preserve the artifact supergraphSdl');
            }
            console.log('ESM_ARTIFACT_OK');
            process.exit(0);
          `,
        ],
        { cwd: artifactsDir },
      );
      expect(stdout).toContain('ESM_ARTIFACT_OK');
    });

    it('skips injecting the fixed build-time supergraph artifact when pollingInterval is enabled', async () => {
      const pollingDir = await fs.promises.mkdtemp(
        pathModule.join(__dirname, 'polling-multi-source-'),
      );
      try {
        const fixtureA = pathModule
          .relative(pollingDir, pathModule.resolve(__dirname, 'fixtures/dummy-schema.graphql'))
          .split('\\')
          .join('/');
        const fixtureB = pathModule
          .relative(pollingDir, pathModule.resolve(__dirname, 'fixtures/dummy-schema-b.graphql'))
          .split('\\')
          .join('/');
        await fs.promises.writeFile(
          pathModule.join(pollingDir, '.meshrc.ts'),
          `export default {
  pollingInterval: 1000,
  sources: [
    { name: 'DummyA', handler: { graphql: { source: ${JSON.stringify(fixtureA)} } } },
    { name: 'DummyB', handler: { graphql: { source: ${JSON.stringify(fixtureB)} } } },
  ],
};\n`,
        );

        await graphqlMesh(DEFAULT_CLI_PARAMS, ['build', `--dir=${pollingDir}`]);

        const builtMesh = await fs.promises.readFile(
          pathModule.join(pollingDir, generatedMeshConfiguration, 'index.ts'),
          'utf8',
        );
        expect(builtMesh).toContain('export const pollingInterval = 1000;');
        expect(builtMesh).not.toContain(`import supergraph from './supergraph.graphql.js'`);
        expect(builtMesh).not.toContain('supergraphSdl:');
      } finally {
        await fs.promises.rm(pollingDir, { recursive: true, force: true });
      }
    });
  });
});
