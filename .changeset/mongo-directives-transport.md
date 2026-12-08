---
"@graphql-mesh/fusion-composition": patch
"@graphql-mesh/transport-mongo": minor
"@omnigraph/mongo": minor
---

Mongo subgraph stack with @mongo__* directives and transport kind mongo

### Why
Mongoose was used for both compose/bootstrap and runtime. Native MongoDB driver execution with hand-writable op-specific directives matches other Mesh protocol stacks.

### What changed
Adds @omnigraph/mongo and @graphql-mesh/transport-mongo with hand-writable @mongo__* directives and transport kind: "mongo". Mongoose remains compose/bootstrap only; runtime uses the native MongoDB driver. GraphQL roots mirror MongoDB collection methods (findOneUser / findUsers / ...).

### Migration
Point Compose at the Mongo loader and serve with transport kind mongo. Regenerate composed SDL. Prefer @mongo__* field directives for hand-written subgraphs as documented in the Mongo protocol pages.
