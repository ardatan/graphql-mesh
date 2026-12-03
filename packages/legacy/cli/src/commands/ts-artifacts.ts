// eslint-disable-next-line import/no-nodejs-modules
import { execFile } from 'node:child_process';
// eslint-disable-next-line import/no-nodejs-modules
import { createRequire } from 'node:module';
// eslint-disable-next-line import/no-nodejs-modules
import { tmpdir } from 'node:os';
// eslint-disable-next-line import/no-nodejs-modules
import { promisify } from 'node:util';
import { getTsconfig } from 'get-tsconfig';
import type { GraphQLSchema } from 'graphql';
import JSON5 from 'json5';
import { codegen } from '@graphql-codegen/core';
import * as typedDocumentNodePlugin from '@graphql-codegen/typed-document-node';
import * as typescriptGenericSdk from '@graphql-codegen/typescript-generic-sdk';
import * as tsOperationsPlugin from '@graphql-codegen/typescript-operations';
import * as tsResolversPlugin from '@graphql-codegen/typescript-resolvers';
import { type Logger } from '@graphql-hive/logger';
import type { Source } from '@graphql-mesh/config';
import { fs, path as pathModule } from '@graphql-mesh/cross-helpers';
import {
  generateIncontextSDKTypes,
  generateUnifiedContextTypeFromIdentifiers,
} from '@graphql-mesh/incontext-sdk-codegen';
import type { RawSourceOutput, YamlConfig } from '@graphql-mesh/types';
import {
  defaultImportFn,
  pathExists,
  printWithCache,
  writeFile,
  writeJSON,
} from '@graphql-mesh/utils';
import { printSchemaWithDirectives } from '@graphql-tools/utils';
import type { GraphQLMeshCLIParams } from '../index.js';
import { generateOperations } from './generate-operations.js';
import { SUPERGRAPH_MODULE_SPECIFIER } from './write-supergraph-artifacts.js';

const BASEDIR_ASSIGNMENT_COMMENT = `/* BASEDIR_ASSIGNMENT */`;

export type MeshArtifactEsmExt = 'js' | 'mjs';

export function getMeshArtifactEmitPlan({
  hasTsConfig,
  tsConfigModule,
  hasPackageJson,
  packageJsonType,
  fileType,
}: {
  hasTsConfig: boolean;
  tsConfigModule?: string;
  hasPackageJson: boolean;
  packageJsonType?: string;
  fileType: 'ts' | 'json' | 'js';
}): {
  esmExt?: MeshArtifactEsmExt;
  cjs: boolean;
  artifactsPackageType?: 'module' | 'commonjs';
} {
  const tsModule = tsConfigModule?.toLowerCase() ?? '';
  const isPackageModule = packageJsonType === 'module';

  const esmAsJs = (): ReturnType<typeof getMeshArtifactEmitPlan> => ({
    esmExt: 'js',
    cjs: false,
    artifactsPackageType: fileType === 'ts' ? undefined : 'module',
  });

  const cjsOnly = (): ReturnType<typeof getMeshArtifactEmitPlan> => ({
    cjs: true,
    artifactsPackageType: fileType === 'ts' ? undefined : 'commonjs',
  });

  const dualCjsPackage = (): ReturnType<typeof getMeshArtifactEmitPlan> => {
    // `fileType: 'ts'` keeps the source artifact only — dual esm+cjs jobs would
    // both write `index.ts` and package metadata would point at missing JS files.
    if (fileType === 'ts') {
      return {
        cjs: true,
        artifactsPackageType: undefined,
      };
    }
    return {
      esmExt: 'mjs',
      cjs: fileType !== 'js',
      artifactsPackageType: fileType === 'js' ? 'module' : 'commonjs',
    };
  };

  if (hasTsConfig) {
    if (tsModule.startsWith('es')) {
      return esmAsJs();
    }
    if (tsModule.startsWith('node') && hasPackageJson) {
      return isPackageModule ? esmAsJs() : cjsOnly();
    }
    // `"type": "module"` means Node loads `.js` as ESM; emitting CJS artifacts
    // into that package (hello-world-esm) makes `exports is not defined`.
    if (hasPackageJson && isPackageModule) {
      return esmAsJs();
    }
    return cjsOnly();
  }
  if (hasPackageJson && isPackageModule) {
    return esmAsJs();
  }
  return dualCjsPackage();
}

export function getMeshArtifactsPackageJson(
  moduleType: 'module' | 'commonjs',
  esmEntry?: 'index.js' | 'index.mjs',
  options: { emitCjs?: boolean } = {},
) {
  const emitCjs = options.emitCjs ?? esmEntry !== 'index.mjs';
  const dualPackage = esmEntry === 'index.mjs' && emitCjs;
  const mjsOnly = esmEntry === 'index.mjs' && !emitCjs;
  return {
    name: 'mesh-artifacts',
    private: true,
    type: moduleType,
    main: mjsOnly ? 'index.mjs' : 'index.js',
    ...(esmEntry ? { module: esmEntry } : {}),
    sideEffects: false,
    typings: 'index.d.ts',
    typescript: {
      definition: 'index.d.ts',
    },
    exports: dualPackage
      ? {
          '.': {
            require: './index.js',
            import: './index.mjs',
          },
          './*': {
            require: './*.js',
            import: './*.mjs',
          },
        }
      : mjsOnly
        ? {
            '.': './index.mjs',
            './*': './*.mjs',
          }
        : {
            '.': './index.js',
            './*': './*.js',
          },
  };
}

/**
 * Load `compilerOptions.module` from the project's `tsconfig.json`, including
 * values inherited via `extends`. Returns `undefined` when there is no
 * tsconfig in `projectDir` itself (parent configs are ignored).
 */
export function readResolvedTsConfigModule(projectDir: string): string | undefined {
  const tsconfig = getTsconfig(projectDir, 'tsconfig.json');
  if (!tsconfig) {
    return undefined;
  }
  if (pathModule.resolve(pathModule.dirname(tsconfig.path)) !== pathModule.resolve(projectDir)) {
    return undefined;
  }
  const moduleOption = tsconfig.config.compilerOptions?.module;
  return typeof moduleOption === 'string' ? moduleOption : undefined;
}

// typescript-operations v7 re-emits the schema enums and inputs used by the documents unless
// `importSchemaTypesFrom` is set. Those types already come from the `typescript` plugin in the same file,
// so point it at a placeholder module and drop the resulting import.
const tsOperationsPluginWithoutSchemaTypes: typeof tsOperationsPlugin = {
  ...tsOperationsPlugin,
  plugin: async (schema, documents, config, info) => {
    const result = await tsOperationsPlugin.plugin(
      schema,
      documents,
      { importSchemaTypesFrom: 'mesh-schema-types', namespacedImportName: '', ...config },
      info,
    );
    if (config.importSchemaTypesFrom || typeof result === 'string') {
      return result;
    }
    return {
      ...result,
      prepend: result.prepend?.filter(statement => !statement.includes('mesh-schema-types')),
    };
  },
};

async function loadTypeScriptCodegenPlugin() {
  return defaultImportFn('@graphql-codegen/typescript');
}

export async function generateTsArtifacts(
  {
    unifiedSchema,
    rawSources,
    mergerType = 'federation',
    documents,
    flattenTypes,
    importedModulesSet,
    baseDir,
    meshConfigImportCodes,
    meshConfigCodes,
    log,
    sdkConfig,
    fileType,
    codegenConfig = {},
    pollingInterval,
  }: {
    unifiedSchema: GraphQLSchema;
    rawSources: readonly RawSourceOutput[];
    mergerType: string;
    documents: Source[];
    flattenTypes: boolean;
    importedModulesSet: Set<string>;
    baseDir: string;
    meshConfigImportCodes: Set<string>;
    meshConfigCodes: Set<string>;
    log: Logger;
    sdkConfig: YamlConfig.SDKConfig;
    fileType: 'ts' | 'json' | 'js';
    codegenConfig: any;
    pollingInterval?: number;
  },
  cliParams: GraphQLMeshCLIParams,
) {
  const artifactsDir = pathModule.join(baseDir, cliParams.artifactsDir);
  log.info('Generating index file in TypeScript');
  for (const rawSource of rawSources) {
    const transformedSchema = (unifiedSchema.extensions as any).sourceMap.get(rawSource);
    const sdl = printSchemaWithDirectives(transformedSchema);
    await writeFile(pathModule.join(artifactsDir, `sources/${rawSource.name}/schema.graphql`), sdl);
  }
  const documentsInput = sdkConfig?.generateOperations
    ? generateOperations(unifiedSchema, sdkConfig.generateOperations)
    : documents;
  const pluginsInput: Record<string, any>[] = [
    {
      typescript: {},
    },
    {
      resolvers: {},
    },
    {
      contextSdk: {},
    },
  ];
  if (documentsInput.length) {
    pluginsInput.push(
      {
        typescriptOperations: {},
      },
      {
        typedDocumentNode: {},
      },
      {
        typescriptGenericSdk: {
          documentMode: 'external',
          importDocumentNodeExternallyFrom: 'NOWHERE',
        },
      },
    );
    const documentHashMap: Record<string, string> = {};
    for (const document of documentsInput) {
      if (document.sha256Hash) {
        documentHashMap[document.sha256Hash] = document.rawSDL || printWithCache(document.document);
      }
    }
    await writeFile(
      pathModule.join(artifactsDir, `persisted_operations.json`),
      JSON.stringify(documentHashMap, null, 2),
    );
  }
  const tsBasePlugin = await loadTypeScriptCodegenPlugin();
  const codegenOutput =
    '// @ts-nocheck\n' +
    (
      await codegen({
        filename: 'types.ts',
        documents: documentsInput,
        config: {
          skipTypename: true,
          flattenGeneratedTypes: flattenTypes,
          onlyOperationTypes: flattenTypes,
          preResolveTypes: flattenTypes,
          namingConvention: 'keep',
          documentMode: 'graphQLTag',
          gqlImport: '@graphql-mesh/utils#gql',
          enumsAsTypes: true,
          ignoreEnumValuesFromSchema: true,
          useIndexSignature: true,
          noSchemaStitching: false,
          contextType: 'MeshContext',
          federation: mergerType === 'federation',
          ...codegenConfig,
        },
        schemaAst: unifiedSchema,
        schema: undefined as any, // This is not necessary on codegen.
        // skipDocumentsValidation: true,
        pluginMap: {
          typescript: tsBasePlugin,
          typescriptOperations: tsOperationsPluginWithoutSchemaTypes,
          typedDocumentNode: typedDocumentNodePlugin,
          typescriptGenericSdk,
          resolvers: tsResolversPlugin,
          contextSdk: {
            plugin: async () => {
              const importCodes = new Set([
                ...meshConfigImportCodes,
                `import { getMesh, type ExecuteMeshFn, type SubscribeMeshFn, type MeshContext as BaseMeshContext, type MeshInstance } from '@graphql-mesh/runtime';`,
                `import { MeshStore, FsStoreStorageAdapter } from '@graphql-mesh/store';`,
                `import { path as pathModule } from '@graphql-mesh/cross-helpers';`,
                `import type { ImportFn } from '@graphql-mesh/types';`,
                `import { fakePromise, fakeRejectPromise } from '@whatwg-node/promise-helpers';`,
              ]);
              const results = await Promise.all(
                rawSources.map(async source => {
                  const sourceMap = unifiedSchema.extensions.sourceMap as Map<
                    RawSourceOutput,
                    GraphQLSchema
                  >;
                  const sourceSchema = sourceMap.get(source);
                  const { identifier, codeAst } = await generateIncontextSDKTypes({
                    schema: sourceSchema,
                    name: source.name,
                    contextVariables: source.contextVariables,
                    flattenTypes,
                    codegenConfig,
                    unifiedContextIdentifier: 'BaseMeshContext',
                  });

                  if (codeAst) {
                    const content = '// @ts-nocheck\n' + codeAst;
                    await writeFile(
                      pathModule.join(artifactsDir, `sources/${source.name}/types.ts`),
                      content,
                    );
                  }

                  if (identifier) {
                    importCodes.add(
                      `import type { ${identifier} } from './sources/${source.name}/types';`,
                    );
                  }

                  return {
                    identifier,
                    codeAst,
                  };
                }),
              );

              let contextType = generateUnifiedContextTypeFromIdentifiers(
                results.map(r => r.identifier).filter((id): id is string => Boolean(id)),
              );

              contextType += '\n\nexport type MeshContext = BaseMeshContext & MeshInContextSDK;';

              let meshMethods = `
${BASEDIR_ASSIGNMENT_COMMENT}

const importFn: ImportFn = <T>(moduleId: string) => {
  const relativeModuleId = (pathModule.isAbsolute(moduleId) ? pathModule.relative(baseDir, moduleId) : moduleId).split('\\\\').join('/').replace(baseDir + '/', '');
  switch(relativeModuleId) {${[...importedModulesSet]
    .map(importedModuleName => {
      const importPathRelativeToBaseDir = pathModule
        .relative(baseDir, importedModuleName)
        .split('\\')
        .join('/');
      let importPath = importedModuleName;
      if (importPath.startsWith('.')) {
        importPath = pathModule.join(baseDir, importPath);
      }
      if (pathModule.isAbsolute(importPath)) {
        importPath = `./${pathModule
          .relative(artifactsDir, importedModuleName)
          .split('\\')
          .join('/')}`;
        importPath = replaceTypeScriptExtension(importPath);
      }
      return `
    case ${JSON.stringify(importPathRelativeToBaseDir)}:
      return import(${JSON.stringify(importPath)}) as T;
    `;
    })
    .join('')}
    default:
      return fakeRejectPromise(new Error(\`Cannot find module '\${relativeModuleId}'.\`));
  }
};

const rootStore = new MeshStore('${cliParams.artifactsDir}', new FsStoreStorageAdapter({
  cwd: baseDir,
  importFn,
  fileType: ${JSON.stringify(fileType)},
}), {
  readonly: ${!pollingInterval},
  validate: false
});

${[...meshConfigCodes].join('\n')}

let meshInstance$: Promise<MeshInstance> | undefined;

export const pollingInterval = ${pollingInterval || null};

export function ${cliParams.builtMeshFactoryName}(): Promise<MeshInstance> {
  if (meshInstance$ == null) {
    if (pollingInterval) {
      setInterval(() => {
        getMeshOptions()
        .then(meshOptions => getMesh(meshOptions))
        .then(newMesh =>
          meshInstance$.then(oldMesh => {
            oldMesh.destroy()
            meshInstance$ = fakePromise(newMesh)
          })
        ).catch(err => {
          console.error("Mesh polling failed so the existing version will be used:", err);
        });
      }, pollingInterval)
    }
    meshInstance$ = getMeshOptions().then(meshOptions => getMesh(meshOptions)).then(mesh => {
      mesh.deferDispose(() => {
        meshInstance$ = undefined;
      });
      return mesh;
    }).catch((err) => {
      meshInstance$ = undefined;
      return fakeRejectPromise(err);
    });
  }
  return meshInstance$;
}

export const execute: ExecuteMeshFn = (...args) => ${
                cliParams.builtMeshFactoryName
              }().then(({ execute }) => execute(...args));

export const subscribe: SubscribeMeshFn = (...args) => ${
                cliParams.builtMeshFactoryName
              }().then(({ subscribe }) => subscribe(...args));`;

              if (documentsInput.length) {
                meshMethods += `
export function ${cliParams.builtMeshSDKFactoryName}<TGlobalContext = any, TOperationContext = any>(globalContext?: TGlobalContext) {
  const sdkRequester$ = ${cliParams.builtMeshFactoryName}().then(({ sdkRequesterFactory }) => sdkRequesterFactory(globalContext));
  return getSdk<TOperationContext, TGlobalContext>((...args) => sdkRequester$.then(sdkRequester => sdkRequester(...args)));
}`;
              }

              return {
                prepend: [[...importCodes].join('\n'), '\n\n'],
                content: [contextType, meshMethods].join('\n\n'),
              };
            },
          },
        },
        plugins: pluginsInput,
      })
    )
      .replace(`import * as Operations from 'NOWHERE';\n`, '')
      .replace(`import { DocumentNode } from 'graphql';`, '')
      .split('(Operations.')
      .join('(');

  const endpointAssignmentESM = `import { fileURLToPath } from '@graphql-mesh/utils';
const baseDir = (() => {
  return pathModule.join(pathModule.dirname(fileURLToPath(import.meta.url)), '${pathModule.relative(
    artifactsDir,
    baseDir,
  )}');
})();`;
  const endpointAssignmentCJS = `const baseDir = (() => {
  return pathModule.join(typeof __dirname === 'string' ? __dirname : '/', '${pathModule.relative(
    artifactsDir,
    baseDir,
  )}');
})();`;

  const tsFilePath = pathModule.join(artifactsDir, 'index.ts');

  const jobs: (() => Promise<void>)[] = [];
  const jsFilePath = pathModule.join(artifactsDir, 'index.js');
  const dtsFilePath = pathModule.join(artifactsDir, 'index.d.ts');

  const supergraphTsPath = pathModule.join(artifactsDir, 'supergraph.graphql.ts');
  const supergraphJsPath = pathModule.join(artifactsDir, 'supergraph.graphql.js');

  const compileSupergraphModule = async (moduleKind: CompileTSModuleKind) => {
    if (!(await pathExists(supergraphTsPath))) {
      return;
    }
    log.info(
      `Compiling supergraph.graphql.ts as ${moduleKind === 'CommonJS' ? 'CommonJS' : 'ES Module'}`,
    );
    await compileTS(supergraphTsPath, moduleKind, [supergraphJsPath]);
  };

  const supergraphMjsPath = pathModule.join(artifactsDir, 'supergraph.graphql.mjs');

  const esmJob = (ext: 'mjs' | 'js') => async () => {
    log.info('Writing index.ts for ESM to the disk.');
    // In the dual output the CJS job later rewrites `supergraph.graphql.js` as CommonJS,
    // so `index.mjs` must import its own `.mjs` copy to get the SDL string as default.
    const esmCodegenOutput =
      ext === 'mjs'
        ? codegenOutput
            .split(`from '${SUPERGRAPH_MODULE_SPECIFIER}'`)
            .join(`from '${SUPERGRAPH_MODULE_SPECIFIER.replace(/\.js$/, '.mjs')}'`)
        : codegenOutput;
    await writeFile(
      tsFilePath,
      esmCodegenOutput.replace(BASEDIR_ASSIGNMENT_COMMENT, endpointAssignmentESM),
    );

    const esmJsFilePath = pathModule.join(artifactsDir, `index.${ext}`);
    if (await pathExists(esmJsFilePath)) {
      await fs.promises.unlink(esmJsFilePath);
    }

    if (fileType !== 'ts') {
      log.info(`Compiling TS file as ES Module to "index.${ext}"`);
      await compileTS(tsFilePath, 'ESNext', [jsFilePath, dtsFilePath]);
      await compileSupergraphModule('ESNext');

      if (ext === 'mjs') {
        if (await pathExists(supergraphJsPath)) {
          await fs.promises.rename(supergraphJsPath, supergraphMjsPath);
        }
        const mjsFilePath = pathModule.join(artifactsDir, 'index.mjs');
        await fs.promises.rename(jsFilePath, mjsFilePath);
      }

      log.info('Deleting index.ts');
      await fs.promises.unlink(tsFilePath);
    }
  };

  const cjsJob = async () => {
    log.info('Writing index.ts for CJS to the disk.');
    await writeFile(
      tsFilePath,
      codegenOutput.replace(BASEDIR_ASSIGNMENT_COMMENT, endpointAssignmentCJS),
    );

    if (await pathExists(jsFilePath)) {
      await fs.promises.unlink(jsFilePath);
    }
    if (fileType !== 'ts') {
      log.info('Compiling TS file as CommonJS Module to `index.js`');
      await compileTS(tsFilePath, 'CommonJS', [jsFilePath, dtsFilePath]);
      await compileSupergraphModule('CommonJS');

      log.info('Deleting index.ts');
      await fs.promises.unlink(tsFilePath);
    }
  };

  const packageJsonJob =
    (
      moduleType: 'module' | 'commonjs',
      esmEntry?: 'index.js' | 'index.mjs',
      options?: { emitCjs?: boolean },
    ) =>
    () =>
      writeJSON(
        pathModule.join(artifactsDir, 'package.json'),
        getMeshArtifactsPackageJson(moduleType, esmEntry, options),
      );

  const tsConfigPath = pathModule.join(baseDir, 'tsconfig.json');
  const packageJsonPath = pathModule.join(baseDir, 'package.json');
  const hasTsConfig = await pathExists(tsConfigPath);
  const hasPackageJson = await pathExists(packageJsonPath);
  let tsConfigModule: string | undefined;
  let packageJsonType: string | undefined;
  if (hasTsConfig) {
    try {
      tsConfigModule = readResolvedTsConfigModule(baseDir);
    } catch {
      // Keep the default emit plan if tsconfig cannot be read.
    }
  }
  if (hasPackageJson) {
    try {
      const packageJson = JSON5.parse(await fs.promises.readFile(packageJsonPath, 'utf-8'));
      packageJsonType = packageJson?.type;
    } catch {
      // Keep the default emit plan if package.json cannot be read.
    }
  }
  const plan = getMeshArtifactEmitPlan({
    hasTsConfig,
    tsConfigModule,
    hasPackageJson,
    packageJsonType,
    fileType,
  });
  if (plan.esmExt) {
    jobs.push(esmJob(plan.esmExt));
  }
  if (plan.cjs) {
    jobs.push(cjsJob);
  }
  if (plan.artifactsPackageType) {
    jobs.push(
      packageJsonJob(
        plan.artifactsPackageType,
        plan.esmExt ? (`index.${plan.esmExt}` as 'index.js' | 'index.mjs') : undefined,
        { emitCjs: plan.cjs },
      ),
    );
  }

  for (const job of jobs) {
    await job();
  }
}

const execFileAsync = promisify(execFile);

export type CompileTSModuleKind = 'ESNext' | 'CommonJS';

async function resolveTscPath(): Promise<string> {
  let tsPackageJsonPath: string;
  if (typeof __filename === 'string') {
    const req = createRequire(__filename);
    tsPackageJsonPath = req.resolve('typescript/package.json');
  } else {
    const { resolveTypeScriptPackageJson } = await import('./resolve-tsc.js');
    tsPackageJsonPath = resolveTypeScriptPackageJson();
  }
  const tsPackageDir = pathModule.dirname(tsPackageJsonPath);
  const tscJsPath = pathModule.join(tsPackageDir, 'lib', 'tsc.js');
  if (await pathExists(tscJsPath)) {
    return tscJsPath;
  }
  const tsPackageJson = JSON.parse(await fs.promises.readFile(tsPackageJsonPath, 'utf8'));
  const tscBin =
    typeof tsPackageJson.bin === 'string'
      ? tsPackageJson.bin
      : (tsPackageJson.bin?.tsc ??
        Object.entries(tsPackageJson.bin ?? {}).find(([name]) => /^tsc\d+$/.test(name))?.[1]);
  const tscBinPath =
    typeof tscBin === 'string' ? pathModule.resolve(tsPackageDir, tscBin) : undefined;
  if (tscBinPath && (await pathExists(tscBinPath))) {
    return tscBinPath;
  }
  throw new Error(`Could not locate tsc executable in TypeScript package at "${tsPackageDir}".`);
}

async function collectFilesRecursive(dir: string, baseDir = dir): Promise<string[]> {
  const entries = await fs.promises.readdir(dir, { withFileTypes: true });
  const files: string[] = [];
  for (const entry of entries) {
    const fullPath = pathModule.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectFilesRecursive(fullPath, baseDir)));
    } else if (entry.isFile()) {
      files.push(pathModule.relative(baseDir, fullPath).split('\\').join('/'));
    }
  }
  return files;
}

function normalizeForSuffixMatch(filePath: string): string {
  const normalized = pathModule.resolve(filePath).split('\\').join('/');
  return globalThis.process?.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export async function compileTS(
  tsFilePath: string,
  module: CompileTSModuleKind,
  outputFilePaths: string[],
) {
  const tscPath = await resolveTscPath();
  const outDir = await fs.promises.mkdtemp(pathModule.join(tmpdir(), 'mesh-tsc-'));
  try {
    let tscFailureOutput = '';
    try {
      await execFileAsync(
        globalThis.process.execPath,
        [
          tscPath,
          tsFilePath,
          '--ignoreConfig',
          '--target',
          'ESNext',
          '--module',
          module,
          '--sourceMap',
          'false',
          '--inlineSourceMap',
          'false',
          '--importHelpers',
          '--allowSyntheticDefaultImports',
          '--esModuleInterop',
          '--declaration',
          '--skipLibCheck',
          '--outDir',
          outDir,
        ],
        {
          cwd: pathModule.dirname(tsFilePath),
          maxBuffer: 10 * 1024 * 1024,
        },
      );
    } catch (err: any) {
      // tsc exits non-zero when diagnostics are reported even if JS/.d.ts emit succeeded.
      if (typeof err?.code !== 'number') {
        throw err;
      }
      tscFailureOutput = [err.stdout, err.stderr].filter(Boolean).join('\n').trim();
    }

    const emittedRelPaths = await collectFilesRecursive(outDir);
    const sortedRelPaths = [...emittedRelPaths].sort((a, b) => b.length - a.length);

    for (const outputFilePath of outputFilePaths) {
      const targetNorm = normalizeForSuffixMatch(outputFilePath);
      const matchedRel = sortedRelPaths.find(rel => {
        const relNorm = globalThis.process?.platform === 'win32' ? rel.toLowerCase() : rel;
        return targetNorm === relNorm || targetNorm.endsWith(`/${relNorm}`);
      });
      if (!matchedRel) {
        const details = tscFailureOutput ? `\n${tscFailureOutput}` : '';
        throw new Error(
          `Failed to compile "${tsFilePath}" to "${outputFilePath}" via tsc.${details}`,
        );
      }
      await fs.promises.mkdir(pathModule.dirname(outputFilePath), { recursive: true });
      await fs.promises.copyFile(pathModule.join(outDir, matchedRel), outputFilePath);
    }
  } finally {
    await fs.promises.rm(outDir, { recursive: true, force: true });
  }
}

/**
 * If the specified path corresponds to a TypeScript file, replace
 * its extension to `.js`.
 *
 * @param {string} path The path to a potential TypeScript file
 * @returns {string}
 */
function replaceTypeScriptExtension(path: string): string {
  let modifiedPath = path;
  if (modifiedPath.toLowerCase().endsWith('.ts')) {
    const extensionStart = modifiedPath.lastIndexOf('.');
    modifiedPath = modifiedPath.substring(0, extensionStart).concat('.js');
  }
  return modifiedPath;
}
