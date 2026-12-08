<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://raw.githubusercontent.com/ardatan/graphql-mesh/ardatan/mesh-v2-docs-scaffold-37e4/website/public/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@graphql-mesh/string-interpolation`

[![npm version](https://img.shields.io/npm/v/@graphql-mesh/string-interpolation.svg)](https://www.npmjs.com/package/@graphql-mesh/string-interpolation)
[![license](https://img.shields.io/npm/l/@graphql-mesh/string-interpolation.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

Dynamic string manipulation

## Installation

```bash
npm i @graphql-mesh/string-interpolation
# or
pnpm add @graphql-mesh/string-interpolation
```

## Usage

```ts
import { stringInterpolator } from '@graphql-mesh/string-interpolation'

const value = stringInterpolator.parse('Bearer {context.token}', {
  context: { token: 'abc' }
})
```

## Documentation

- [GraphQL Mesh docs](https://graphql-mesh.dev/v2/guides/interpolation)
- [GitHub repository](https://github.com/ardatan/graphql-mesh)
- [Issue tracker](https://github.com/ardatan/graphql-mesh/issues)
