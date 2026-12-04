---
'@omnigraph/sql': minor
'@graphql-mesh/transport-sql': minor
'@graphql-mesh/fusion-composition': minor
'@graphql-mesh/mysql': minor
---

## TL;DR (breaking)

New SQL subgraph stack: `@omnigraph/sql` + `@graphql-mesh/transport-sql` with hand-writable
`@sql` and one transport `kind: "sql"`.

One field directive `@sql` covers reads and writes via `kind`
(`ROW` | `ROWS` | `CONNECTION` | `COUNT` | `INSERT` | `UPDATE` | `DELETE`).
Relations use the same `@sql` with `$this` binders in `where`.

**Removed from the monorepo** (compose loaders / transports):

- `@omnigraph/mysql`, `@omnigraph/sqlite`
- `@graphql-mesh/transport-mysql`, `@graphql-mesh/transport-sqlite`

**Legacy v0 handler** (same YAML entrypoint, now calls `@omnigraph/sql` + `transport-sql`):

- `@graphql-mesh/mysql` -- `pool` / `tableFields` supported

Adapters are `postgres` | `mysql` | `sqlite` via loader `adapter` / URI / `options.adapter`. All
three are end-to-end on the new stack.

## Migration (compose)

```ts
// before
loadSQLiteSubgraph('chinook', { db: 'chinook.db' })
loadMySQLSubgraph('employees', { endpoint: 'mysql://…' })

// after -- adapter from URI protocol (or env URL); `adapter` optional override
loadSqlSubgraph('chinook', { endpoint: 'file:chinook.db' })
loadSqlSubgraph('employees', { endpoint: 'mysql://…' })
loadSqlSubgraph('shop', { endpoint: 'postgres://…' })
loadSqlSubgraph('shop', { endpoint: 'localhost:5432/shop' }) // host-style -> postgres
loadSqlSubgraph('shop', { adapter: 'postgres' }) // or from DATABASE_URL / PG*
```

Emitted GraphQL uses the shared Mesh SQL naming. Old raw-table / String-where surfaces are
gone -- recompose and update client queries.

`mesh-migrate-config` and public website docs are intentionally unchanged here.

## Migration (client args / `@sql`)

Coming from the previous SQL packs, the client list/count filter arg renames
`filter: AlbumFilter` -> `where: AlbumFilter` (input type name still `*Filter`).

New hand-writable `@sql` binders: `where` (equality/joins and structured client filter),
separate `orderBy` / `limit` / `offset` / `first` / `after`, `set` for INSERT/UPDATE,
`selection`, and `through` for M2M. Object spread (`...$args.where`) is only needed when
merging fixed predicates with the client `where` input; alone, use bare `$args.where`.

```graphql
# sole client where
albums(where: AlbumFilter, orderBy: [AlbumOrderBy!], limit: Int, offset: Int): [Album!]!
  @sql(
    table: "albums"
    kind: ROWS
    where: "$args.where"
    orderBy: "$args.orderBy"
    limit: "$args.limit"
    offset: "$args.offset"
    selection: """
      id: AlbumId
      title: Title
    """
  )

# join + client where
albums(where: AlbumFilter, orderBy: [AlbumOrderBy!], limit: Int, offset: Int): [Album!]!
  @sql(
    table: "albums"
    kind: ROWS
    where: """
      ArtistId: $this.id
      ...$args.where
    """
    orderBy: "$args.orderBy"
    limit: "$args.limit"
    offset: "$args.offset"
    selection: """
      id: AlbumId
      title: Title
    """
  )
```

## What else changed

- Mesh rename / naming-convention transforms rewrite `$args.*` and `$this.*` inside `@sql`
- Type-level `@sql` on OBJECT (`$this` keys) wires `resolveReference` + Hive `Query._entities`
  -- no Query `entity: true`
- Transport DataLoader-batches ROW/ROWS equality lookups (`WHERE col IN (...)`)
- Selection lookahead planner for mysql/sqlite: multi-hop belongs-to `LEFT JOIN`,
  has-many JSON subselects, column pruning, DataLoader fallback
- Postgres plan path when a Node `pg.Pool` is available (registry from `@sql`, relation
  plans via `singleRelation` / `manyRelation`)
- e2e `sqlite-chinook`, `mysql-employees`, and `postgres-geodb` (pinned `world.sql` seed) use
  the new stack (full table set; no artificial `includeTables` filter)
- Optional `softDelete: { column, tables? }` on loader / `@transport(options)`: reads add
  `column IS NULL`; `DELETE` becomes `UPDATE … SET column = now` (plan path skipped when set).
  Omitted `tables` = all; defined `tables` (including `[]`) = allowlist only
- Richer `where` filters: `like` / `ilike`, `BooleanFilter`, `BigIntFilter`, nested belongs-to
  (`where: { artist: { name: { eq: "X" } } }` -> `EXISTS`)
- Postgres computed columns: `CREATE FUNCTION users_full_name(users)…STABLE`
  -> GraphQL `fullName` via `@sql(selection: "fullName: $fn.public.users_full_name")`
- Many-to-many shortcuts: junction with two FKs -> `Playlist.tracks` / `Track.playlists` via
  `@sql(through:)` (junction type kept)
- `CONNECTION` pagination uses **keyset** cursors (`after` = opaque order-column values), not
  SQL `OFFSET`
- Filters / `orderBy` use a full column catalog so selection pruning cannot drop predicates
- Sole-PK -> `id` alias skips when that name collides with another column's field name;
  sole-PK output nullability follows the database column; `@key` only when a PK exists
- Generated columns omitted from create/update inputs and SET mappings
- MySQL has-many JSON subselects cap children before `JSON_ARRAYAGG` (correlated rank)

## Reliability / review follow-ups (this PR)

- Shared `pg.Pool`: one schema binding per pool (conflicting schema rejected); `SET search_path`
  fail-closed without double-release under `pool.query` (callback wait path covered)
- Binary columns map to `GraphQLByte` by **base type** (not `enum('BINARY',…)` labels); wider
  MySQL `BIT(n)` maps to `Byte`; `BIT(1)` Buffer values coerce to boolean before GraphQL
  serialize; `int(n) unsigned` keeps UNSIGNED → BigInt; joined / has-many rows encode Buffer;
  SQLite skips JSON has-many folds that project `Byte`
- MySQL generated columns: only `STORED` / `VIRTUAL GENERATED` (not `DEFAULT_GENERATED`)
- Batching: reject `$this` pagination binders; omit only the equality `$args` leaf (keep sibling
  filters such as `input.filter` in the loader identity); planner keys vs column bindings
  (`limit: $args.id` binds as a column)
- Postgres: sequence defaults via real `nextval(` (not inside quoted literals); computed functions
  match argument relation **schema + name**; PK/FK introspect joins scoped to the source table;
  `is_generated` columns marked generated; FK introspect via `pg_catalog` (non-owner safe);
  pool config uses discrete URI fields so `sslmode` cannot override `ssl.ca`
- `tableFields`: always keeps PK, FK, and NOT NULL insert-required columns; second FK to the
  same ref gets a column-stem relation field name instead of being skipped
- Legacy mysql `ssl.ca` path -> PEM; MySQL FKs limited to the loaded schema
- Mutations: reject structured `where` that is `null` / non-object / empty, or that produces no
  SQL predicate; soft-delete marker alone is not enough to authorize DELETE/UPDATE
- Empty `IN ()` -> FALSE; empty `nin: []` -> TRUE (so NOT/OR compose); mutations reject
  pure tautologies
- LEFT JOIN presence via always-projected join column; cursor encode prefers SQL column keys
- SQLite introspect: ASCII-fold FK match; INTEGER PK autoIncrement only when not WITHOUT ROWID /
  DESC PK
- Nested relation filters keep finite self-referential paths (depth-bounded metadata)
- Rename/naming: `$this` / through binders + single-pass selection key rewrite; **nested input
  binder walks, type-scoped flat / through rename maps, and bare inline selection rename walks
  remain deferred** (no further rename scope)
