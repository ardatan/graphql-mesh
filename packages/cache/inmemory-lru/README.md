<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://raw.githubusercontent.com/ardatan/graphql-mesh/ardatan/mesh-v2-docs-scaffold-37e4/website/public/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@graphql-mesh/cache-inmemory-lru`

[![npm version](https://img.shields.io/npm/v/@graphql-mesh/cache-inmemory-lru.svg)](https://www.npmjs.com/package/@graphql-mesh/cache-inmemory-lru)
[![license](https://img.shields.io/npm/l/@graphql-mesh/cache-inmemory-lru.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

In-memory LRU key-value cache adapter for GraphQL Mesh.

## Installation

```bash
npm i @graphql-mesh/cache-inmemory-lru
# or
pnpm add @graphql-mesh/cache-inmemory-lru
```

## Usage

```ts
import InMemoryLRUCache from '@graphql-mesh/cache-inmemory-lru'

const cache = new InMemoryLRUCache()
await cache.set('key', 'value')
```

## Documentation

- [GraphQL Mesh docs](https://graphql-mesh.dev/v2/guides/response-caching)
- [GitHub repository](https://github.com/ardatan/graphql-mesh)
- [Issue tracker](https://github.com/ardatan/graphql-mesh/issues)
