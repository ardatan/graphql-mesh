<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://raw.githubusercontent.com/ardatan/graphql-mesh/ardatan/mesh-v2-docs-scaffold-37e4/website/public/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@graphql-mesh/runtime`

[![npm version](https://img.shields.io/npm/v/@graphql-mesh/runtime.svg)](https://www.npmjs.com/package/@graphql-mesh/runtime)
[![license](https://img.shields.io/npm/l/@graphql-mesh/runtime.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

Legacy Mesh runtime that builds an executable Mesh instance from sources, transforms, and plugins.

## Installation

```bash
npm i @graphql-mesh/runtime
# or
pnpm add @graphql-mesh/runtime
```

## Usage

```ts
import { getMesh } from '@graphql-mesh/runtime'

const mesh = await getMesh(options)
const result = await mesh.execute('{ __typename }')
```

## Documentation

- [GraphQL Mesh docs](https://graphql-mesh.dev/v2/guides/migration/from-v0-v1)
- [GitHub repository](https://github.com/ardatan/graphql-mesh)
- [Issue tracker](https://github.com/ardatan/graphql-mesh/issues)
