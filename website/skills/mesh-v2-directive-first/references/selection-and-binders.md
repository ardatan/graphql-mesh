# Selection and binders

Binders name values Mesh inserts into HTTP paths, SQL predicates, protobuf maps, and selection
mappings. Trace every binder before renaming GraphQL or wire fields.

## Core binders

| Binder     | Meaning                                                                                                                                            |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------- |
| `$args`    | Arguments on the GraphQL field being resolved                                                                                                      |
| `$this`    | Fields already selected on the parent or entity object                                                                                             |
| `$batch`   | List of parent objects for a batch hop (`@resolveTo` string `args`, or type-level `@connect`)                                                      |
| `$env`     | Environment values (never print secrets)                                                                                                           |
| `$context` | Gateway or server context values when configured                                                                                                   |
| `$config`  | Connect source / transport config bag (`{$config...}` in Connect HTTP templates and JSONSelection; other interpolators only if they supply config) |

Path forms: `$args.id`, `$this.TrackId`, `$batch.id`, nested objects and lists per protocol dialect.

## HTTP / Connect selection

Connect `selection` maps the upstream JSON (or equivalent) into GraphQL fields. Prefer direct field
names and sub-selections. Use `$this` / `$args` in HTTP templates with `{...}` interpolation
(`{$args.id}`, `{$this.id}`).

```graphql
type Query {
  customer(id: ID!): Customer
    @connect(
      source: "api"
      http: { GET: "/customers/{$args.id}" }
      selection: """
      id
      name
      """
    )
}
```

```graphql
type Track @key(fields: "id") {
  id: ID!
  reviews: [Review]
    @connect(
      source: "api"
      http: { GET: "/reviews?trackId={$this.id}" }
      selection: "id rating text"
    )
}
```

### Connect `http.queryParams`

`queryParams` is a Connectors **object mapping** (not a free-form query string): named fields
(`id: $args.ids`), bare `$args` spreads, null omit, and repeated array params. Source then connect
queryParams append (duplicate keys are kept). Nested objects must be expanded at compose time
(`"filter[gt]": $args.filter.gt`) or use `->jsonStringify()`; runtime deepObject flatten for
queryParams is gone. Prefer regenerating OpenAPI / JSON Schema / OData subgraphs after loader
upgrades so baked selections stay correct.

### Entity fill: `$this` vs `$batch`

Type-level `@connect` can fill an entity one of two ways:

- **`$this`** (per-entity HTTP): `GET: "/products/{$this.id}"` issues one upstream call per distinct
  entity reference. This is the path that works today without Connect entity batching.
- **`$batch`** (list batching): put `$batch.<key>` in `queryParams`, path, body, or header `value`
  so one HTTP request carries the key list. Keep a list `selection` that includes the key fields so
  Mesh can rematch rows. Optional `batch: { maxSize: N }` chunks the list when the upstream limits
  page size. Do not mix `$this` and `$batch` on the same connector.

  Type-level Connect `$batch` / `batch.maxSize` is the entity-batching path. Treat the examples
  below as correct **after** that feature merges (open work: Connect entity `$batch` loader /
  `BatchSettings`). Until then, prefer `$this` fills or `@resolveTo` `$batch` hops.

```graphql
# DO - type-level Connect entity batch (one HTTP for many refs; after entity batching lands)
type Product
  @key(fields: "id")
  @connect(
    source: "ecom"
    http: {
      GET: "/products"
      queryParams: """
      id: $batch.id
      """
    }
    selection: "id name"
    batch: { maxSize: 50 }
  ) {
  id: ID!
  name: String
}

# DO - per-entity fill when the upstream has no list/batch endpoint (works today)
type Product
  @key(fields: "id")
  @connect(source: "ecom", http: { GET: "/products/{$this.id}" }, selection: "id name") {
  id: ID!
  name: String
}

# DO NOT - mix $this and $batch on the same @connect
```

`$batch` already drives `@resolveTo` batch hops on master (`args: "ids: $batch.authorId"`). See
`/v2/guides/interpolation.md` and `/v2/guides/selection-mapping.md`.

## DO / DO NOT

```
# DO - select fields directly from the response root
id
name

# DO NOT - wrap a plain root object in an unnecessary outer `$ { ... }` when direct
# field names work
```

```graphql
# DO - use {$args.id} / {$this.id} in Connect HTTP templates
http: { GET: "/items/{$args.id}" }

# DO NOT - invent binder names ($input, $root, $parent) unless a Mesh dialect documents them
```

## Protocol notes

- **SQL `@sql`:** predicates and maps reuse `$args` / `$this` (for example `TrackId: $args.id` on a
  query field, `TrackId: $this.id` on a type-level entity fill).
- **Protobuf `@protobuf__rpc`:** `args` maps GraphQL to request fields with `$args.<name>` (and
  `$args.input.<field>` for input RPC shapes).
- **Mongo and similar:** reuse `$args` / `$this`; they may not support the full JSONSelection method
  set. See `/v2/guides/selection-mapping.md`.

Shared interpolation (`{$env.X}`, `{$request.headers.x->first}`, `??` / `?!` / `->match`) is
documented under `/v2/guides/interpolation.md`.

## Checklist

- [ ] Every `$args` / `$this` / `$batch` path matches a real GraphQL field or argument
- [ ] Type-level Connect batch connectors use list `selection` with key fields and do not mix
      `$this` with `$batch`
- [ ] HTTP templates use `{...}` forms documented for Connect
- [ ] Rename transforms, if any, are applied so binders still match after GraphQL renames
- [ ] No secrets inlined; prefer `$env` and ask the user for values
