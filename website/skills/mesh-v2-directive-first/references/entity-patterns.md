# Entity patterns

Use Federation `@key` so Mesh can merge the same object across subgraphs. Prefer Mesh docs under
`/v2/guides/entities-across-subgraphs.md` for full examples.

## Choose a pattern

| Goal                        | Prefer                                                               |
| --------------------------- | -------------------------------------------------------------------- |
| Name the shared object      | `@key(fields: "id")` on the type                                     |
| One-object entry (ById)     | `@lookup` / `@is`, or Connect/protocol `entity: true` / `$this` maps |
| List / batch entry (ByIds)  | Type Merging `@merge`, or batched Connect / protocol maps            |
| Contribute fields to entity | Resolvable `@key` plus a type-level or field-level fill              |
| Non-entity field delegation | `@resolveTo` or gateway `additionalResolvers`                        |

## DO / DO NOT

```graphql
# DO - owning subgraph: resolvable @key with the fields it serves
type Book @key(fields: "id") {
  id: ID!
  title: String
}

# DO - reference-only stub in another subgraph
type Book @key(fields: "id", resolvable: false) {
  id: ID!
}

# DO NOT - add fields on a subgraph that marks the key resolvable: false
# without also providing a fill (Connect / protocol / @lookup / @merge)
```

```graphql
# DO - when contributing fields, keep @key resolvable and define how to load the entity
# (type-level @connect registers resolveReference; field-level reviews alone does not)
type Book
  @key(fields: "id")
  @connect(source: "reviews", http: { GET: "/books/{$this.id}" }, selection: "id") {
  id: ID!
  reviews: [Review]
    @connect(source: "reviews", http: { GET: "/books/{$this.id}/reviews" }, selection: "id rating")
}

# DO NOT - invent a second identity field as @key when `id` already identifies the object
# across subgraphs (compound keys only when the product truly needs them)
```

## ALWAYS / NEVER / PREFER

- ALWAYS declare `@key` on shared entity types before adding cross-subgraph fields
- ALWAYS align entity fills (`$this` / `$batch` / `entity: true` / `@lookup`) with the key fields
- NEVER leave a resolvable `@key` without a way for the subgraph to load that entity
- PREFER type-level `@connect` `$batch` (plus `batch.maxSize` when needed) **after** Connect entity
  batching lands, when the upstream has a list/batch endpoint; PREFER `$this` per-entity HTTP only
  when no batch endpoint exists
- PREFER `@merge` for list/batch entry; PREFER `@lookup` / single-object fills for ById
- PREFER `@resolveTo` only when Federation entity hops are not enough

## Checklist

- [ ] Every shared type that merges across subgraphs has a consistent `@key`
- [ ] Stubs that only point at an entity use `resolvable: false`
- [ ] Contributing subgraphs can resolve the entity (Connect, protocol map, `@lookup`, or `@merge`)
- [ ] Client query that spans subgraphs succeeds after `mesh-compose` and serve
