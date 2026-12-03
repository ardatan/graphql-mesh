import { paramCase } from 'param-case';
import { Logger } from '@graphql-hive/logger';
import { MemPubSub, type PubSub } from '@graphql-hive/pubsub';
import { path } from '@graphql-mesh/cross-helpers';
import type { ImportFn, KeyValueCache, MeshFetch, YamlConfig } from '@graphql-mesh/types';
import { parseWithCache } from '@graphql-mesh/utils';
import { CodeFileLoader } from '@graphql-tools/code-file-loader';
import { GraphQLFileLoader } from '@graphql-tools/graphql-file-loader';
import { loadDocuments, loadTypedefs } from '@graphql-tools/load';
import type { Source as GraphQLToolsSource } from '@graphql-tools/utils';
import { printSchemaWithDirectives } from '@graphql-tools/utils';
import { fetch as defaultFetch, TextEncoder } from '@whatwg-node/fetch';

const crypto = globalThis.crypto;

type ResolvedPackage<T> = {
  moduleName: string;
  resolved: T;
};

interface GetPackageOptions {
  name: string;
  type: string;
  importFn: ImportFn;
  cwd: string;
  additionalPrefixes?: string[];
}

const LEGACY_MERGER_ALIAS_PARAM_CASES = new Set([
  'bare',
  'merger-bare',
  'stitching',
  'merger-stitching',
]);

const LEGACY_MERGER_ALIAS_PACKAGE_NAMES = new Set([
  '@graphql-mesh/merger-bare',
  '@graphql-mesh/merger-stitching',
]);

/**
 * Maps legacy `bare` and `stitching` merger names (short names, prefixed names,
 * and `@graphql-mesh/merger-*` package names) to `federation`.
 */
export function resolveLegacyMergerName(name: string): string {
  const trimmed = name.trim();
  if (
    LEGACY_MERGER_ALIAS_PACKAGE_NAMES.has(trimmed.toLowerCase()) ||
    LEGACY_MERGER_ALIAS_PARAM_CASES.has(paramCase(trimmed))
  ) {
    return 'federation';
  }
  return name;
}

export async function getPackage<T>({
  name,
  type,
  importFn,
  cwd,
  additionalPrefixes = [],
}: GetPackageOptions): Promise<ResolvedPackage<T>> {
  const casedType = paramCase(type);
  const effectiveName = casedType === 'merger' ? resolveLegacyMergerName(name) : name;
  const casedName = paramCase(effectiveName);
  const prefixes = ['@graphql-mesh/', ...additionalPrefixes];
  const initialPossibleNames = [
    casedName,
    `${casedName}-${casedType}`,
    `${casedType}-${casedName}`,
    casedType,
  ];
  const possibleNames: string[] = [];
  for (const prefix of prefixes) {
    for (const possibleName of initialPossibleNames) {
      possibleNames.push(`${prefix}${possibleName}`);
    }
  }
  for (const possibleName of initialPossibleNames) {
    possibleNames.push(possibleName);
  }
  if (effectiveName.includes('-')) {
    possibleNames.push(effectiveName);
  }
  const possibleModules = possibleNames.concat(path.resolve(cwd, effectiveName));

  for (const moduleName of possibleModules) {
    try {
      const exported = await importFn(moduleName, true);
      const resolved = exported.default || (exported as T);
      const relativeModuleName = path.isAbsolute(moduleName) ? name : moduleName;
      return {
        moduleName: relativeModuleName,
        resolved,
      };
    } catch (err) {
      const error: Error = err;
      if (
        !error.message.includes(`Cannot find module '${moduleName}'`) &&
        !error.message.includes(`Cannot find package '${moduleName}'`) &&
        !error.message.includes(`Could not locate module`)
      ) {
        throw new Error(
          `Unable to load ${type} matching ${name} while resolving ${moduleName}: ${error.stack}`,
        );
      }
    }
  }

  throw new Error(`Unable to find ${type} matching ${name}`);
}

export async function resolveAdditionalTypeDefs(baseDir: string, additionalTypeDefs: string) {
  if (additionalTypeDefs) {
    const sources = await loadTypedefs(additionalTypeDefs, {
      cwd: baseDir,
      loaders: [new CodeFileLoader(), new GraphQLFileLoader()],
    });
    return sources.map(
      source =>
        source.document ||
        parseWithCache(source.rawSDL || printSchemaWithDirectives(source.schema)),
    );
  }
  return undefined;
}

export async function resolveCustomFetch({
  fetchConfig,
  importFn,
  cwd,
  additionalPackagePrefixes,
}: {
  fetchConfig?: string;
  importFn: ImportFn;
  cwd: string;
  additionalPackagePrefixes: string[];
}): Promise<{
  fetchFn: MeshFetch;
  code: string;
}> {
  if (!fetchConfig) {
    return {
      fetchFn: defaultFetch,
      code: `const fetchFn = await import('@whatwg-node/fetch').then(m => m?.fetch || m);`,
    };
  }
  const { moduleName, resolved: fetchFn } = await getPackage<MeshFetch>({
    name: fetchConfig,
    type: 'fetch',
    importFn,
    cwd,
    additionalPrefixes: additionalPackagePrefixes,
  });
  const processedModuleName = moduleName.startsWith('.') ? path.join('..', moduleName) : moduleName;
  const code = `const fetchFn = await import(${JSON.stringify(processedModuleName)}).then(m => m?.fetch || m);`;

  return {
    fetchFn,
    code,
  };
}

export async function resolveCache(
  cacheConfig: YamlConfig.Config['cache'] = {
    localforage: {},
  },
  importFn: ImportFn,
  cwd: string,
  log: Logger,
  additionalPackagePrefixes: string[],
): Promise<{
  cache: KeyValueCache;
  code: string;
}> {
  const cacheName = Object.keys(cacheConfig)[0].toString();
  const config = cacheConfig[cacheName];

  const { moduleName, resolved: Cache } = await getPackage<any>({
    name: cacheName,
    type: 'cache',
    importFn,
    cwd,
    additionalPrefixes: additionalPackagePrefixes,
  });

  // Only pass what cache implementations still read:
  // - importFn: file cache
  // - log: redis / cfw-kv diagnostics
  // (pubsub/store/disposables are unused after destroy-pubsub → DisposableSymbols)
  const cache = new Cache({
    ...config,
    importFn,
    log,
  });

  const code = `const MeshCache = await import(${JSON.stringify(moduleName)}).then(handleImport);
  const cache = new MeshCache({
      ...${JSON.stringify(config)},
      importFn,
      log,
    })`;

  return {
    cache,
    code,
  };
}

export async function resolvePubSub(
  pubsubYamlConfig: YamlConfig.Config['pubsub'],
  importFn: ImportFn,
  cwd: string,
  additionalPackagePrefixes: string[],
): Promise<{
  code: string;
  importCode: string;
  pubsub: PubSub;
}> {
  if (pubsubYamlConfig) {
    let pubsubName: string;
    let pubsubConfig: any;
    if (typeof pubsubYamlConfig === 'string') {
      pubsubName = pubsubYamlConfig;
    } else {
      pubsubName = pubsubYamlConfig.name;
      pubsubConfig = pubsubYamlConfig.config;
    }

    const { moduleName, resolved: PubSubCtor } = await getPackage<any>({
      name: pubsubName,
      type: 'pubsub',
      importFn,
      cwd,
      additionalPrefixes: additionalPackagePrefixes,
    });

    const pubsub = new PubSubCtor(pubsubConfig);

    const code = `const PubSub = await import(${JSON.stringify(moduleName)}).then(handleImport);
    const pubsub = new PubSub(${JSON.stringify(pubsubConfig)});`;

    return {
      code,
      importCode: '',
      pubsub,
    };
  } else {
    const pubsub = new MemPubSub();

    const code = `const pubsub = new MemPubSub();`;

    return {
      code,
      importCode: `import { MemPubSub } from '@graphql-hive/pubsub';`,
      pubsub,
    };
  }
}

export async function resolveDocuments(
  documentsConfig: YamlConfig.Config['documents'],
  cwd: string,
): Promise<Source[]> {
  if (!documentsConfig) {
    return [];
  }
  return loadDocuments(documentsConfig, {
    loaders: [new CodeFileLoader(), new GraphQLFileLoader()],
    skipGraphQLImport: true,
    cwd,
  });
}

export async function resolveLogger(
  loggerConfig: YamlConfig.Config['logger'],
  importFn: ImportFn,
  cwd: string,
  additionalPackagePrefixes: string[],
  initialLoggerPrefix = '',
): Promise<{
  importCode: string;
  code: string;
  log: Logger;
}> {
  if (loggerConfig) {
    const { moduleName, resolved: log } = await getPackage<Logger>({
      name: loggerConfig,
      type: 'logger',
      importFn,
      cwd,
      additionalPrefixes: additionalPackagePrefixes,
    });
    const processedModuleName = moduleName.startsWith('.')
      ? path.join('..', moduleName)
      : moduleName;

    return {
      log,
      importCode: ``,
      code: `const log = await import(${JSON.stringify(processedModuleName)}).then(handleImport);`,
    };
  }
  const log = new Logger({ prefix: initialLoggerPrefix });
  return {
    log,
    importCode: `import { Logger } from '@graphql-hive/logger';`,
    code: `const log = new Logger({ prefix: ${JSON.stringify(initialLoggerPrefix)} });`,
  };
}

export async function hashSHA256(str: string) {
  const textEncoder = new TextEncoder();
  const utf8 = textEncoder.encode(str);
  const hashBuffer = await crypto.subtle.digest('SHA-256', utf8);
  let hashHex = '';
  for (const bytes of new Uint8Array(hashBuffer)) {
    hashHex += bytes.toString(16).padStart(2, '0');
  }
  return hashHex;
}

export interface Source extends GraphQLToolsSource {
  sha256Hash?: string;
}
