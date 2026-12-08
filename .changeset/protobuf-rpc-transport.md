---
"@graphql-mesh/fusion-composition": minor
"@graphql-mesh/grpc": minor
"@graphql-mesh/transport-protobuf": minor
"@graphql-mesh/utils": patch
"@omnigraph/protobuf": minor
---

gRPC author/loader/transport surface replaced by a generic protobuf RPC stack

### Why
Hand-written and generated SDL should describe protobuf RPCs without opaque roots / FileDescriptorSet bags on @transport. One transport kind covers gRPC dial today and HTTP unary via http(s):// locations, matching other Mesh typed-RPC surfaces.

### What changed
- Omnigraph protobuf loader and @graphql-mesh/transport-protobuf use @protobuf__rpc with typed args / selection mapping strings (field id + protobuf type).
- @protobuf__rpc requires method: String! and selection: String! (loader SDL and transport reject missing or empty values).
- Subgraph _entities / entity: true resolveReference dispatch is wired for protobuf RPC subgraphs.
- Legacy gRPC-only author surfaces that embedded descriptors on @transport are removed (0.x breaking).

### Migration
```graphql
# After: package-qualified method + selection mapping
type Query {
  getUser(id: ID!): User
    @protobuf__rpc(
      method: "users.Users/GetUser"
      selection: "1: id
2: name"
    )
}
```

Regenerate composed SDL after upgrading. Point @transport at kind protobuf with a gRPC or http(s) location as documented for the transport package.
