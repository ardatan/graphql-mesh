<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://raw.githubusercontent.com/ardatan/graphql-mesh/ardatan/mesh-v2-docs-scaffold-37e4/website/public/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@graphql-mesh/json-selection`

[![npm version](https://img.shields.io/npm/v/@graphql-mesh/json-selection.svg)](https://www.npmjs.com/package/@graphql-mesh/json-selection)
[![license](https://img.shields.io/npm/l/@graphql-mesh/json-selection.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

Shared JSONSelection parser and evaluator for Mesh Connectors mappings

## Installation

```bash
npm i @graphql-mesh/json-selection
# or
pnpm add @graphql-mesh/json-selection
```

## Usage

```ts
import { applySelection } from '@graphql-mesh/json-selection'

const projected = applySelection('$.title', data, { vars: {} })
```

## Documentation

- [GraphQL Mesh docs](https://graphql-mesh.dev/v2/guides/selection-mapping)
- [GitHub repository](https://github.com/ardatan/graphql-mesh)
- [Issue tracker](https://github.com/ardatan/graphql-mesh/issues)
