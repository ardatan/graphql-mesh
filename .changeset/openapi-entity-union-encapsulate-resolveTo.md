---
'@graphql-mesh/transport-connect': patch
'@graphql-mesh/subgraph': patch
---

Fix Federation entity lookup and encapsulate roots when serving Mesh subgraph SDL.

OpenAPI status unions that keep `@connect(entity: true)` on a Query field now
wire `resolveReference` onto `@key` object members of the union, so
`_entities` fills fields like `User.name` instead of returning a stub.

`buildSubgraphSchema` installs local `@resolveTo` resolvers for encapsulate
namespace fields (`sourceFieldName: "__typename"` returns an empty object;
same-schema field targets delegate to the inaccessible source field) so HTTP
transport does not forward client selections such as `gql { ... }` upstream.
