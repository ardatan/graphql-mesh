<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://raw.githubusercontent.com/ardatan/graphql-mesh/ardatan/mesh-v2-docs-scaffold-37e4/website/public/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@graphql-tools/executor-http`

[![npm version](https://img.shields.io/npm/v/@graphql-tools/executor-http.svg)](https://www.npmjs.com/package/@graphql-tools/executor-http)
[![license](https://img.shields.io/npm/l/@graphql-tools/executor-http.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

HTTP GraphQL executor

## Installation

```bash
npm i @graphql-tools/executor-http
# or
pnpm add @graphql-tools/executor-http
```

## Usage

```ts
import { buildHTTPExecutor } from '@graphql-tools/executor-http'

const executor = buildHTTPExecutor({
  endpoint: 'https://example.com/graphql'
})
```

## Documentation

- [GraphQL Mesh docs](https://graphql-mesh.dev/v2/protocols/graphql)
- [GitHub repository](https://github.com/ardatan/graphql-mesh)
- [Issue tracker](https://github.com/ardatan/graphql-mesh/issues)
