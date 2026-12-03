import { Logger } from '@graphql-hive/logger';
import { path as pathModule } from '@graphql-mesh/cross-helpers';
import { defaultImportFn, writeFile } from '@graphql-mesh/utils';
import { processConfig } from '../src/process.js';
import { getPackage, resolveLegacyMergerName } from '../src/utils.js';

describe('processConfig', () => {
  const generatedMeshConfiguration = '.mesh';

  it('should be possible to load custom fetch function', async () => {
    const config = await processConfig(
      {
        customFetch: './mesh-config-sources/custom-fetch.ts',
        sources: [],
      },
      {
        dir: __dirname,
        generateCode: true,
      },
    );

    // Verify that the code has been generated
    expect(config).toBeDefined();
    expect(config.importCodes).toBeDefined();

    let meshConfigContent = '';

    // Find the custom fetch
    const codesIterator = config.codes.values();
    let codesIteratorResult = codesIterator.next();
    let includesCustomFetch;
    while (!codesIteratorResult.done) {
      if (codesIteratorResult.value.startsWith('const fetchFn = await import(')) {
        meshConfigContent = meshConfigContent.concat(codesIteratorResult.value, '\n');
        includesCustomFetch = true;
        break;
      }
      codesIteratorResult = codesIterator.next();
    }
    expect(includesCustomFetch).toBeTruthy();

    expect(meshConfigContent).toBeDefined();

    // Adding export of fetch function so its resolution is actually attempted
    meshConfigContent = meshConfigContent.concat('export { fetchFn };', '\n');

    meshConfigContent = meshConfigContent.replace('await import', 'fakeImport');
    meshConfigContent =
      'const fakeImport = m => require("@whatwg-node/promise-helpers").fakePromise(require(m));\n' +
      meshConfigContent;

    // Create a .ts file with the codes and importCodes content
    const meshConfigPath = pathModule.join(__dirname, generatedMeshConfiguration, '/index.ts');
    await writeFile(meshConfigPath, meshConfigContent);

    const { fetchFn } = await import(meshConfigPath);
    expect(fetchFn).toBeDefined();
  });

  it('passes @resolveTo in additionalTypeDefs through without synthesizing classic resolvers', async () => {
    const processed = await processConfig(
      {
        sources: [],
        additionalTypeDefs: /* GraphQL */ `
          extend type Book {
            author: Author
              @resolveTo(
                sourceName: "Authors"
                sourceTypeName: "Query"
                sourceFieldName: "authorById"
                sourceArgs: { id: "{root.authorId}" }
              )
          }
        `,
      },
      {
        dir: __dirname,
        generateCode: true,
      },
    );

    // No synthesized classic resolvers pushed into additionalResolvers.
    expect(processed.additionalResolvers).toEqual([]);
    // @resolveTo directive definition is prepended so SDL stays valid.
    expect(processed.additionalTypeDefs).toHaveLength(2);
    const allCodes = [...processed.codes].join('\n');
    expect(allCodes).toContain('directive @resolveTo');
    expect(allCodes).not.toContain('additionalResolversFromTypeDefs');
  });

  describe('legacy merger aliases', () => {
    const aliasSpellings = [
      'bare',
      'Bare',
      'merger-bare',
      'mergerBare',
      '@graphql-mesh/merger-bare',
      'stitching',
      'Stitching',
      'merger-stitching',
      'mergerStitching',
      '@graphql-mesh/merger-stitching',
    ];

    it.each(aliasSpellings)(
      'aliases merger "%s" to federation in processConfig and generated code',
      async merger => {
        const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
        try {
          const processed = await processConfig(
            {
              merger,
              sources: [],
            },
            {
              dir: __dirname,
              generateCode: true,
            },
          );
          expect(processed.merger.name).toBe('federation');
          const allCodes = [...processed.codes].join('\n');
          expect(allCodes).toContain('@graphql-mesh/merger-federation');
          expect(allCodes).not.toContain('@graphql-mesh/merger-bare');
          expect(allCodes).not.toContain('@graphql-mesh/merger-stitching');
          expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining('aliased to "federation"'));
        } finally {
          warnSpy.mockRestore();
        }
      },
    );

    it.each([
      'bare',
      'merger-bare',
      '@graphql-mesh/merger-bare',
      'stitching',
      'merger-stitching',
      '@graphql-mesh/merger-stitching',
    ])('resolves getPackage(%s, merger) to @graphql-mesh/merger-federation', async name => {
      const resolved = await getPackage({
        name,
        type: 'merger',
        importFn: defaultImportFn,
        cwd: __dirname,
      });
      expect(resolved.moduleName).toBe('@graphql-mesh/merger-federation');
      expect(typeof resolved.resolved).toBe('function');
    });

    it('keeps federation and custom merger names untouched without warning', async () => {
      expect(resolveLegacyMergerName('federation')).toBe('federation');
      expect(resolveLegacyMergerName('@graphql-mesh/merger-federation')).toBe(
        '@graphql-mesh/merger-federation',
      );
      expect(resolveLegacyMergerName('./custom-merger.js')).toBe('./custom-merger.js');

      const warnSpy = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => {});
      try {
        const processed = await processConfig(
          {
            merger: '@graphql-mesh/merger-federation',
            sources: [],
          },
          {
            dir: __dirname,
          },
        );
        expect(processed.merger.name).toBe('federation');
        expect(warnSpy).not.toHaveBeenCalled();
      } finally {
        warnSpy.mockRestore();
      }
    });
  });
});
