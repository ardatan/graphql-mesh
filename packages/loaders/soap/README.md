<p align="center">
  <a href="https://graphql-mesh.dev">
    <img src="https://raw.githubusercontent.com/ardatan/graphql-mesh/ardatan/mesh-v2-docs-scaffold-37e4/website/public/logo.svg" height="80" alt="GraphQL Mesh" />
  </a>
</p>

# `@omnigraph/soap`

[![npm version](https://img.shields.io/npm/v/@omnigraph/soap.svg)](https://www.npmjs.com/package/@omnigraph/soap)
[![license](https://img.shields.io/npm/l/@omnigraph/soap.svg)](https://github.com/ardatan/graphql-mesh/blob/master/LICENSE)

Loader that generates a GraphQL subgraph schema from a SOAP WSDL.

## Installation

```bash
npm i @omnigraph/soap
# or
pnpm add @omnigraph/soap
```

## Usage

```ts
import { loadSOAPSubgraph } from '@omnigraph/soap'

const weather = loadSOAPSubgraph('weather', {
  source: './weather.wsdl',
  endpoint: 'https://example.com/soap'
})
```

## Documentation

- [GraphQL Mesh docs](https://graphql-mesh.dev/v2/protocols/http-rest)
- [GitHub repository](https://github.com/ardatan/graphql-mesh)
- [Issue tracker](https://github.com/ardatan/graphql-mesh/issues)
