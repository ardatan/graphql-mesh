# Selection and binders

Binders name values Mesh inserts into HTTP paths, SQL predicates, protobuf maps, and selection
mappings. Trace every binder before renaming GraphQL or wire fields.

## Core binders

| Binder     | Meaning                                                |
| ---------- | ------------------------------------------------------ |
| `$args`    | Arguments on the GraphQL field being resolved          |
| `$this`    | Fields already selected on the parent or entity object |
| `$batch`   | Batch entity resolution input (list of keys)           |
| `$env`     | Environment values (never print secrets)               |
| `$context` | Gateway or server context values when configured       |

Path forms: `$args.id`, `$this.TrackId`, nested objects and lists per protocol dialect.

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
- [ ] HTTP templates use `{...}` forms documented for Connect
- [ ] Rename transforms, if any, are applied so binders still match after GraphQL renames
- [ ] No secrets inlined; prefer `$env` and ask the user for values
