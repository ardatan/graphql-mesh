<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://raw.githubusercontent.com/ardatan/graphql-mesh/ardatan/mesh-v2-docs-scaffold-37e4/website/public/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@graphql-tools/stitch`

[![npm version](https://img.shields.io/npm/v/@graphql-tools/stitch.svg)](https://www.npmjs.com/package/@graphql-tools/stitch)
[![license](https://img.shields.io/npm/l/@graphql-tools/stitch.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

Schema stitching utilities for combining GraphQL schemas

## Installation

```bash
npm i @graphql-tools/stitch
# or
pnpm add @graphql-tools/stitch
```

## Usage

```ts
import { stitchSchemas } from '@graphql-tools/stitch'

const gatewaySchema = stitchSchemas({
  subschemas: [{ schema: usersSchema }, { schema: postsSchema }]
})
```

## Documentation

- [GraphQL Mesh docs](https://graphql-mesh.dev/v2/concepts/stitching)
- [GitHub repository](https://github.com/ardatan/graphql-mesh)
- [Issue tracker](https://github.com/ardatan/graphql-mesh/issues)
