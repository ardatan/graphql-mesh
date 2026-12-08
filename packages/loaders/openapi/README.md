<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://raw.githubusercontent.com/ardatan/graphql-mesh/ardatan/mesh-v2-docs-scaffold-37e4/website/public/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@omnigraph/openapi`

[![npm version](https://img.shields.io/npm/v/@omnigraph/openapi.svg)](https://www.npmjs.com/package/@omnigraph/openapi)
[![license](https://img.shields.io/npm/l/@omnigraph/openapi.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

Loader that generates a GraphQL subgraph schema from OpenAPI / Swagger documents.

## Installation

```bash
npm i @omnigraph/openapi
# or
pnpm add @omnigraph/openapi
```

## Usage

```ts
import { loadOpenAPISubgraph } from '@omnigraph/openapi'

const petstore = loadOpenAPISubgraph('petstore', {
  source: './openapi.yaml',
  endpoint: 'https://petstore.example.com/api'
})
```

## Documentation

- [GraphQL Mesh docs](https://graphql-mesh.dev/v2/protocols/http-rest)
- [GitHub repository](https://github.com/ardatan/graphql-mesh)
- [Issue tracker](https://github.com/ardatan/graphql-mesh/issues)
