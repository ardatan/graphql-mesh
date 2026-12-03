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
                  t.callExpression(t.identifier('require'), [t.stringLiteral('node:url')]),
                  t.identifier('pathToFileURL'),
                ),
                [t.identifier('__filename')],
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
    '@babel/plugin-proposal-class-properties',
    '@babel/plugin-proposal-explicit-resource-management',
    '@babel/plugin-syntax-top-level-await',
    '@babel/plugin-transform-class-static-block',
    transformImportMetaUrl,
  ],
};
