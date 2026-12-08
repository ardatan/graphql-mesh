---
"@graphql-mesh/subgraph": minor
---

Add @graphql-mesh/subgraph with buildSubgraphSchema

### Why
Authors need one entrypoint that turns Mesh subgraph SDL into an executable Federation subgraph for Apollo Router / Hive Gateway without hand-wiring transports and entity resolvers.

### What changed
buildSubgraphSchema accepts { typeDefs, resolvers }, an array of modules, or bare Mesh SDL, plus Mesh runtime options (fetch, pubsub, transports, ...) in the second argument. Transports wire directive execution automatically; Federation Spec draft @lookup / @is / @internal become entity resolvers for Query._entities; Query._service { sdl } is installed.

### Migration
```ts
import { createYoga } from 'graphql-yoga'
import { buildSubgraphSchema } from '@graphql-mesh/subgraph'

const schema = await buildSubgraphSchema(typeDefs, { pubsub, fetch })
const yoga = createYoga({ schema })
```
