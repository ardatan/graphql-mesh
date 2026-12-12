function moduleRequire(t) {
  // Use module.require so ESM packages that bind a local `require`
  // via createRequire(import.meta.url) do not hit a TDZ after CJS transform.
  return t.memberExpression(t.identifier('module'), t.identifier('require'));
}

function transformImportMetaUrl({ types: t }) {
  return {
    visitor: {
      MetaProperty(path) {
        if (
          path.node.meta.name === 'import' &&
          path.node.property.name === 'meta' &&
          path.parentPath.isMemberExpression() &&
          path.parentPath.node.property.name === 'url'
        ) {
          path.parentPath.replaceWith(
            t.memberExpression(
              t.callExpression(
                t.memberExpression(
                  t.callExpression(moduleRequire(t), [t.stringLiteral('node:url')]),
                  t.identifier('pathToFileURL'),
                ),
                [t.identifier('__filename')],
              ),
              t.identifier('href'),
            ),
          );
        }
      },
      CallExpression(path) {
        const callee = path.node.callee;
        if (
          t.isMemberExpression(callee) &&
          t.isMetaProperty(callee.object) &&
          callee.object.meta.name === 'import' &&
          callee.object.property.name === 'meta' &&
          t.isIdentifier(callee.property, { name: 'resolve' })
        ) {
          path.replaceWith(
            t.memberExpression(
              t.callExpression(
                t.memberExpression(
                  t.callExpression(moduleRequire(t), [t.stringLiteral('node:url')]),
                  t.identifier('pathToFileURL'),
                ),
                [
                  t.callExpression(
                    t.memberExpression(moduleRequire(t), t.identifier('resolve')),
                    path.node.arguments,
                  ),
                ],
              ),
              t.identifier('href'),
            ),
          );
        }
      },
    },
  };
}

module.exports = {
  presets: [
    ['@babel/preset-env', { targets: { node: process.versions.node.split('.')[0] } }],
    '@babel/preset-typescript',
  ],
  plugins: [
    // Before class-properties: needed for type-graphql in
    // examples/stitching/subservice-languages/javascript (schema-stitching parity).
    'babel-plugin-transform-typescript-metadata',
    ['@babel/plugin-proposal-decorators', { version: 'legacy' }],
    'babel-plugin-parameter-decorator',
    '@babel/plugin-proposal-class-properties',
    '@babel/plugin-proposal-explicit-resource-management',
    '@babel/plugin-syntax-top-level-await',
    '@babel/plugin-transform-class-static-block',
    transformImportMetaUrl,
  ],
};
