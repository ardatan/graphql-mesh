/**
 * Skip Yarn's builtin PnP TypeScript compat patch when `typescript` is an npm:
 * alias (e.g. `@typescript/typescript6`). That shim has no `lib/_tsc.js`, so the
 * optional patch only produces YN0066 noise under node-modules.
 *
 * See yarnpkg/berry#7190 / microsoft/typescript-go#4368.
 */
module.exports = {
  name: 'plugin-disable-typescript-compat',
  factory: require => {
    const { structUtils } = require('@yarnpkg/core');

    return {
      hooks: {
        reduceDependency: async dependency => {
          if (structUtils.stringifyIdent(dependency) !== 'typescript') {
            return dependency;
          }

          if (!dependency.range.startsWith('patch:')) {
            return dependency;
          }

          // Only strip the builtin compat patch, not project patches under .yarn/patches.
          if (!dependency.range.includes('builtin<compat/typescript>')) {
            return dependency;
          }

          const source = dependency.range.match(/^patch:([^#]+)/)?.[1];
          if (!source) {
            return dependency;
          }

          return {
            ...dependency,
            range: structUtils.parseDescriptor(decodeURIComponent(source)).range,
          };
        },
      },
    };
  },
};
