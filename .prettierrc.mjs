import guildConfig from '@theguild/prettier-config';

const {
  importOrder,
  importOrderParserPlugins: guildImportOrderParserPlugins,
  overrides: guildOverrides,
  ...guildRest
} = guildConfig;

export default {
  ...guildRest,
  overrides: [
    { files: '*.json', options: { trailingComma: 'none' } },
    ...guildOverrides,
    {
      // Drop sort-imports for MDX (babel cannot parse MDX). Keep importOrder*
      // off the root config so those options are not inherited here as unknown.
      files: '*.mdx',
      options: {
        plugins: ['prettier-plugin-sh', 'prettier-plugin-pkg'],
      },
    },
    {
      files: ['*.{js,jsx,cjs,mjs,ts,tsx,cts,mts}'],
      options: {
        importOrder,
        importOrderParserPlugins: ['explicitResourceManagement', ...guildImportOrderParserPlugins],
      },
    },
  ],
};
