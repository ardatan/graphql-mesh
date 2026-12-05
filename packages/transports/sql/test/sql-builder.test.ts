import { resolveSqlitePath } from '../src/adapter.js';
import { parseSqlMapping } from '../src/mapping.js';
import {
  buildDelete,
  buildInsert,
  buildMysqlMutationReadback,
  buildSelect,
  buildSelectByColumnIn,
  buildUpdate,
  encodeKeysetCursor,
  escapeSqlStringLiteral,
  mapRowToGraphql,
  mapRowToGraphqlWithJoins,
} from '../src/sql-builder.js';
import { parseSqlThrough } from '../src/through.js';

describe('buildSelect', () => {
  const selection = parseSqlMapping(`
    id: AlbumId
    title: Title
    artistId: ArtistId
  `);

  it('builds ROW by id', () => {
    const { sql, params } = buildSelect('sqlite', {
      table: 'albums',
      kind: 'ROW',
      selection,
      whereMapping: parseSqlMapping(`AlbumId: $args.id`),
      graphqlArgs: { id: '1' },
    });
    expect(sql).toContain('FROM "albums"');
    expect(sql).toContain('"AlbumId" = ?');
    expect(sql).toContain('LIMIT ?');
    expect(params).toEqual(['1', 1]);
  });

  it('builds filtered ROWS with bare $args.where (no spread needed alone)', () => {
    const { sql, params } = buildSelect('sqlite', {
      table: 'albums',
      kind: 'ROWS',
      selection,
      whereMapping: parseSqlMapping(`$args.where`),
      planners: {
        orderBy: '$args.orderBy',
        limit: '$args.limit',
        offset: '$args.offset',
      },
      graphqlArgs: {
        where: { title: { startsWith: 'For' } },
        orderBy: ['TITLE_ASC'],
        limit: 2,
        offset: 0,
      },
    });
    expect(sql).toContain('"Title" LIKE ?');
    expect(sql).toContain('ORDER BY "Title" ASC');
    expect(params[0]).toBe('For%');
    expect(params).toContain(2);
  });

  it('fails closed for unset whole-value $env / {$env.*} where binders', () => {
    const prev = process.env.MESH_TEST_SQL_MISSING_SCOPE;
    delete process.env.MESH_TEST_SQL_MISSING_SCOPE;
    try {
      for (const where of [
        '$env.MESH_TEST_SQL_MISSING_SCOPE',
        '{$env.MESH_TEST_SQL_MISSING_SCOPE}',
      ]) {
        const { sql } = buildSelect('sqlite', {
          table: 'albums',
          kind: 'COUNT',
          selection,
          whereMapping: parseSqlMapping(where),
          graphqlArgs: {},
        });
        expect(sql).toContain('SELECT COUNT(*)');
        expect(sql).toContain('WHERE 0');
      }
    } finally {
      if (prev === undefined) delete process.env.MESH_TEST_SQL_MISSING_SCOPE;
      else process.env.MESH_TEST_SQL_MISSING_SCOPE = prev;
    }
  });

  it('merges join equality with ...$args.where spread', () => {
    const { sql, params } = buildSelect('sqlite', {
      table: 'albums',
      kind: 'ROWS',
      selection,
      whereMapping: parseSqlMapping(`
        ArtistId: $this.id
        ...$args.where
      `),
      planners: {
        orderBy: '$args.orderBy',
        limit: '$args.limit',
      },
      parent: { id: 42 },
      graphqlArgs: {
        where: { title: { eq: 'X' } },
        orderBy: ['TITLE_ASC'],
        limit: 5,
      },
    });
    expect(sql).toContain('"ArtistId" = ?');
    expect(sql).toContain('"Title" = ?');
    expect(params[0]).toBe(42);
    expect(params[1]).toBe('X');
  });

  it('maps rows to GraphQL fields and stringifies id', () => {
    expect(mapRowToGraphql({ AlbumId: 1, Title: 'A', ArtistId: 2 }, selection)).toEqual({
      id: '1',
      title: 'A',
      artistId: 2,
    });
  });

  it('supports nested belongs-to filters and like/ilike', () => {
    const { sql, params } = buildSelect('sqlite', {
      table: 'albums',
      kind: 'ROWS',
      selection,
      whereMapping: parseSqlMapping(`$args.where`),
      graphqlArgs: {
        where: {
          artist: { name: { startsWith: 'A' } },
          title: { ilike: '%rock%' },
        },
      },
      relationFilters: [
        {
          field: 'artist',
          relatedTable: 'artists',
          localColumn: 'ArtistId',
          refColumn: 'ArtistId',
          columns: new Map([['name', 'Name']]),
        },
      ],
    });
    expect(sql).toContain('EXISTS (SELECT 1 FROM "artists" AS "_rf0"');
    expect(sql).toContain('"_rf0"."Name" LIKE ?');
    expect(sql).toContain('"_rf0"."ArtistId" = "t"."ArtistId"');
    expect(sql).toContain('LOWER("t"."Title") LIKE LOWER(?)');
    expect(params).toEqual(['A%', '%rock%']);
  });

  it('rejects nested relation filters past max depth instead of dropping them', () => {
    // Metadata only goes one level; a deeper input path must throw, not silently
    // omit the inner predicate (which would widen the result set).
    expect(() =>
      buildSelect('sqlite', {
        table: 'employees',
        kind: 'ROWS',
        selection: parseSqlMapping(`
          id: EmployeeId
          name: LastName
        `),
        whereMapping: parseSqlMapping(`$args.where`),
        graphqlArgs: {
          where: {
            manager: {
              manager: {
                name: { eq: 'Adams' },
              },
            },
          },
        },
        relationFilters: [
          {
            field: 'manager',
            relatedTable: 'employees',
            localColumn: 'ReportsTo',
            refColumn: 'EmployeeId',
            columns: new Map([
              ['id', 'EmployeeId'],
              ['name', 'LastName'],
            ]),
            // Truncated like collectRelationFilters past MAX_RELATION_FILTER_DEPTH
            nestedRelationFilters: undefined,
          },
        ],
      }),
    ).toThrow(/relation filter nesting exceeds max depth/);
  });

  it('rejects boolean-wrapped nested filters past max depth instead of dropping them', () => {
    expect(() =>
      buildSelect('sqlite', {
        table: 'employees',
        kind: 'ROWS',
        selection: parseSqlMapping(`
          id: EmployeeId
          name: LastName
        `),
        whereMapping: parseSqlMapping(`$args.where`),
        graphqlArgs: {
          where: {
            manager: {
              manager: {
                and: [{ name: { eq: 'Adams' } }],
              },
            },
          },
        },
        relationFilters: [
          {
            field: 'manager',
            relatedTable: 'employees',
            localColumn: 'ReportsTo',
            refColumn: 'EmployeeId',
            columns: new Map([
              ['id', 'EmployeeId'],
              ['name', 'LastName'],
            ]),
            nestedRelationFilters: undefined,
          },
        ],
      }),
    ).toThrow(/relation filter nesting exceeds max depth/);
  });

  it('filters many-to-many via @sql(through) EXISTS', () => {
    const through = parseSqlThrough(`
      table: playlist_track
      local: PlaylistId
      remote: TrackId
      parent: $this.id
      target: TrackId
    `);
    const { sql, params } = buildSelect('sqlite', {
      table: 'tracks',
      kind: 'ROWS',
      selection: parseSqlMapping(`
        id: TrackId
        name: Name
      `),
      whereMapping: parseSqlMapping(`$args.where`),
      graphqlArgs: { where: null },
      parent: { id: 1 },
      through,
    });
    expect(sql).toContain(
      'EXISTS (SELECT 1 FROM "playlist_track" AS "_m2m" WHERE "_m2m"."PlaylistId" = ? AND "_m2m"."TrackId" = "t"."TrackId"',
    );
    expect(sql).toContain('FROM "tracks" AS "t"');
    expect(params).toEqual([1]);
  });

  it('keeps false predicate when through parent is unresolved', () => {
    const through = parseSqlThrough(`
      table: playlist_track
      local: PlaylistId
      remote: TrackId
      parent: $this.id
      target: TrackId
    `);
    const { sql, params } = buildSelect('sqlite', {
      table: 'tracks',
      kind: 'ROWS',
      selection: parseSqlMapping(`id: TrackId`),
      whereMapping: parseSqlMapping(`$args.where`),
      graphqlArgs: { where: null },
      parent: {},
      through,
    });
    expect(sql).toContain('1 = 0');
    expect(params).toEqual([]);
  });

  it('emits DEFAULT VALUES for empty INSERT', () => {
    const empty = parseSqlMapping(``);
    expect(buildInsert('sqlite', 't', empty, {}, []).sql).toBe('INSERT INTO "t" DEFAULT VALUES');
    expect(buildInsert('postgres', 't', empty, {}, ['id']).sql).toContain('DEFAULT VALUES');
    expect(buildInsert('mysql', 't', empty, {}, []).sql).toBe('INSERT INTO `t` () VALUES ()');
  });

  it('selects postgres $fn computed columns', () => {
    const { sql } = buildSelect('postgres', {
      table: 'users',
      kind: 'ROW',
      selection: parseSqlMapping(`
        id: id
        fullName: $fn.public.users_full_name
      `),
      whereMapping: parseSqlMapping(`id: $args.id`),
      graphqlArgs: { id: 1 },
    });
    expect(sql).toContain('FROM "users" AS "t"');
    expect(sql).toContain('"public"."users_full_name"("t") AS "fullName"');
  });

  it('applies keyset after cursor for CONNECTION (no OFFSET)', () => {
    const after = encodeKeysetCursor([{ graphqlField: 'id', sqlColumn: 'AlbumId', dir: 'ASC' }], {
      id: 7,
    });
    const { sql, params } = buildSelect('sqlite', {
      table: 'albums',
      kind: 'CONNECTION',
      selection,
      whereMapping: parseSqlMapping(`$args.where`),
      planners: { first: '$args.first', after: '$args.after', orderBy: '$args.orderBy' },
      graphqlArgs: { where: {}, first: 1, after, orderBy: ['ID_ASC'] },
      columnCatalog: new Map([
        ['id', 'AlbumId'],
        ['title', 'Title'],
        ['artistId', 'ArtistId'],
      ]),
    });
    // NULL-aware expansion (not SQL row tuples) so null cursors match adapter ordering.
    expect(sql).toContain('"AlbumId" > ?');
    expect(sql).not.toContain('OFFSET');
    expect(params).toEqual([7, 2]);
  });

  it('appends unique tie-breaker and defaults order from uniqueKeys', () => {
    const { sql: titled } = buildSelect('sqlite', {
      table: 'albums',
      kind: 'CONNECTION',
      selection,
      whereMapping: parseSqlMapping(`$args.where`),
      planners: { first: '$args.first', orderBy: '$args.orderBy' },
      graphqlArgs: { where: {}, first: 1, orderBy: ['TITLE_ASC'] },
      columnCatalog: new Map([
        ['id', 'AlbumId'],
        ['title', 'Title'],
      ]),
      uniqueKeys: [{ graphqlField: 'id', sqlColumn: 'AlbumId' }],
    });
    expect(titled).toContain('ORDER BY "Title" ASC, "AlbumId" ASC');

    const { sql: composite } = buildSelect('sqlite', {
      table: 'playlist_track',
      kind: 'CONNECTION',
      selection: parseSqlMapping(`playlistId: PlaylistId\ntrackId: TrackId`),
      whereMapping: parseSqlMapping(`$args.where`),
      planners: { first: '$args.first' },
      graphqlArgs: { where: {}, first: 2 },
      columnCatalog: new Map([
        ['playlistId', 'PlaylistId'],
        ['trackId', 'TrackId'],
      ]),
      uniqueKeys: [
        { graphqlField: 'playlistId', sqlColumn: 'PlaylistId' },
        { graphqlField: 'trackId', sqlColumn: 'TrackId' },
      ],
    });
    expect(composite).toContain('ORDER BY "PlaylistId" ASC, "TrackId" ASC');
  });

  it('encodes keyset cursors from t__ aliases and handles NULL after', () => {
    // Cursor must include the unique tie-breaker that CONNECTION order appends.
    const specs = [
      { graphqlField: 'nickname', sqlColumn: 'Nickname', dir: 'ASC' as const },
      { graphqlField: 'id', sqlColumn: 'UserId', dir: 'ASC' as const },
    ];
    const cursor = encodeKeysetCursor(specs, { t__Nickname: null, t__UserId: 3 });
    const { sql, params } = buildSelect('sqlite', {
      table: 'users',
      kind: 'CONNECTION',
      selection: parseSqlMapping(`nickname: Nickname`),
      whereMapping: parseSqlMapping(`$args.where`),
      planners: { first: '$args.first', after: '$args.after', orderBy: '$args.orderBy' },
      graphqlArgs: { where: {}, first: 1, after: cursor, orderBy: ['NICKNAME_ASC'] },
      columnCatalog: new Map([
        ['nickname', 'Nickname'],
        ['id', 'UserId'],
      ]),
      uniqueKeys: [{ graphqlField: 'id', sqlColumn: 'UserId' }],
    });
    // SQLite ASC NULLS FIRST: after NULL → remaining non-NULLs (+ unique tie-break).
    expect(sql).toContain('"Nickname" IS NOT NULL');
    expect(sql).toContain('"UserId"');
    expect(params[params.length - 1]).toBe(2);

    const { sql: pgSql } = buildSelect('postgres', {
      table: 'users',
      kind: 'CONNECTION',
      selection: parseSqlMapping(`nickname: Nickname`),
      whereMapping: parseSqlMapping(`$args.where`),
      planners: { first: '$args.first', after: '$args.after', orderBy: '$args.orderBy' },
      graphqlArgs: { where: {}, first: 1, after: cursor, orderBy: ['NICKNAME_ASC'] },
      columnCatalog: new Map([
        ['nickname', 'Nickname'],
        ['id', 'UserId'],
      ]),
      uniqueKeys: [{ graphqlField: 'id', sqlColumn: 'UserId' }],
    });
    // Postgres ASC NULLS LAST: after a NULL cursor there is nothing left.
    expect(pgSql).toContain('1 = 0');
  });

  it('keeps filter columns when selection is pruned', () => {
    const { sql, params } = buildSelect('sqlite', {
      table: 'albums',
      kind: 'ROWS',
      selection: parseSqlMapping(`id: AlbumId`),
      whereMapping: parseSqlMapping(`$args.where`),
      planners: { limit: '$args.limit' },
      graphqlArgs: { where: { title: { eq: 'X' } }, limit: 5 },
      columnCatalog: new Map([
        ['id', 'AlbumId'],
        ['title', 'Title'],
      ]),
    });
    expect(sql).toContain('"Title" = ?');
    expect(params[0]).toBe('X');
  });

  it('limits MySQL has-many JSON children before aggregation', () => {
    const { sql } = buildSelect('mysql', {
      table: 'artists',
      kind: 'ROWS',
      selection: parseSqlMapping(`id: ArtistId`),
      whereMapping: parseSqlMapping(`$args.where`),
      graphqlArgs: { where: {} },
      hasMany: [
        {
          fieldName: 'albums',
          table: 'albums',
          joinColumn: 'ArtistId',
          parentGraphqlField: 'id',
          parentColumn: 'ArtistId',
          selection: parseSqlMapping(`title: Title`),
          limit: 2,
          // Unique rank independent of client projection (title alone is not unique).
          rankColumn: 'AlbumId',
        },
      ],
    });
    expect(sql).toContain('json_arrayagg');
    expect(sql).toContain('SELECT COUNT(*)');
    expect(sql).toContain('`AlbumId`');
    expect(sql).toMatch(/<= 2/);
    expect(sql).not.toMatch(/LIMIT 2\)/);
  });

  it('applies structured $args.where on UPDATE and rejects unresolved binders', () => {
    const cols = new Map([['id', 'AlbumId']]);
    const upd = buildUpdate(
      'sqlite',
      'albums',
      parseSqlMapping(`Title: $args.input.title`),
      parseSqlMapping(`$args.where`),
      { input: { title: 'X' }, where: { id: { eq: 7 } } },
      ['AlbumId'],
      undefined,
      cols,
    );
    expect(upd.sql).toContain('"AlbumId" = ?');
    expect(upd.params).toEqual(['X', 7]);

    expect(() =>
      buildUpdate(
        'sqlite',
        'albums',
        parseSqlMapping(`Title: $args.input.title`),
        parseSqlMapping(`AlbumId: $args.id`),
        { input: { title: 'X' } },
        ['AlbumId'],
      ),
    ).toThrow(/resolved to undefined/);

    expect(() =>
      buildUpdate(
        'sqlite',
        'albums',
        parseSqlMapping(`Title: $args.input.title`),
        parseSqlMapping(`$args.where`),
        { input: { title: 'X' }, where: { unknownField: { eq: 1 } } },
        ['AlbumId'],
        undefined,
        cols,
      ),
    ).toThrow(/no SQL predicate/);

    expect(() =>
      buildUpdate(
        'sqlite',
        'albums',
        parseSqlMapping(`Title: $args.input.title`),
        parseSqlMapping(`$args.where`),
        { input: { title: 'X' }, where: null },
        ['AlbumId'],
        undefined,
        cols,
      ),
    ).toThrow(/non-null object/);

    expect(() => buildDelete('sqlite', 'albums', parseSqlMapping(``), {})).toThrow(
      /requires a where predicate/,
    );

    expect(() =>
      buildDelete('sqlite', 'albums', parseSqlMapping(``), {}, { column: 'deleted_at' }),
    ).toThrow(/requires a where predicate/);

    // Column named like a planner key must still bind (not skipped as legacy planner).
    const byLimitCol = buildDelete('sqlite', 'tickets', parseSqlMapping(`limit: $args.id`), {
      id: 9,
    });
    expect(byLimitCol.sql).toContain('"limit" = ?');
    expect(byLimitCol.params).toEqual([9]);

    // Empty nin alone is a tautology; must not authorize mutations (with mapped columns).
    expect(() =>
      buildDelete(
        'sqlite',
        'albums',
        parseSqlMapping(`$args.where`),
        { where: { title: { nin: [] } } },
        undefined,
        new Map([['title', 'Title']]),
      ),
    ).toThrow(/no SQL predicate/);
  });

  it('treats empty nin as TRUE so NOT/OR compose correctly; physical limit is not LIMIT', () => {
    const withNotNin = buildSelect('sqlite', {
      table: 'albums',
      kind: 'ROWS',
      selection,
      whereMapping: parseSqlMapping(`$args.where`),
      graphqlArgs: { where: { not: { title: { nin: [] } } } },
      columnCatalog: new Map([['title', 'Title']]),
    });
    // nin: [] → TRUE; NOT TRUE folds to FALSE (no rows)
    expect(withNotNin.sql).toMatch(/\b0\b/);
    expect(withNotNin.sql).not.toContain('NOT (');

    const withOrNin = buildSelect('sqlite', {
      table: 'albums',
      kind: 'ROWS',
      selection,
      whereMapping: parseSqlMapping(`$args.where`),
      graphqlArgs: {
        where: { or: [{ title: { nin: [] } }, { title: { eq: 'X' } }] },
      },
      columnCatalog: new Map([['title', 'Title']]),
    });
    // OR with a tautology branch folds to TRUE
    expect(withOrNin.sql).toMatch(/\b1\b/);
    expect(withOrNin.sql).not.toContain(' OR ');

    // `limit: $args.id` is a physical column, not page size.
    const physicalLimit = buildSelect('sqlite', {
      table: 'tickets',
      kind: 'ROWS',
      selection: parseSqlMapping(`id: id`),
      whereMapping: parseSqlMapping(`limit: $args.id`),
      graphqlArgs: { id: 3 },
      columnCatalog: new Map([['limit', 'limit']]),
    });
    expect(physicalLimit.sql).toContain('"limit" = ?');
    expect(physicalLimit.params).toEqual([3]);
    expect(physicalLimit.sql).not.toMatch(/LIMIT \?$/);
  });

  it('classifies stuffed limit binders via column catalog (take vs physical limit)', () => {
    // limit: $args.take (no limit column) → planner pagination from take
    const takeLimit = buildSelect('sqlite', {
      table: 'albums',
      kind: 'ROWS',
      selection: parseSqlMapping(`id: AlbumId`),
      whereMapping: parseSqlMapping(`limit: $args.take`),
      graphqlArgs: { take: 5 },
      columnCatalog: new Map([['id', 'AlbumId']]),
    });
    expect(takeLimit.sql).toMatch(/LIMIT \?$/);
    expect(takeLimit.params).toEqual([5]);
    expect(takeLimit.sql).not.toContain('"limit" =');

    // Physical limit column mapped as limit: $args.limit → equality, not LIMIT
    const physicalNamedLimit = buildSelect('sqlite', {
      table: 'tickets',
      kind: 'ROWS',
      selection: parseSqlMapping(`id: id`),
      whereMapping: parseSqlMapping(`limit: $args.limit`),
      graphqlArgs: { limit: 9 },
      columnCatalog: new Map([
        ['id', 'id'],
        ['limit', 'limit'],
      ]),
    });
    expect(physicalNamedLimit.sql).toContain('"limit" = ?');
    expect(physicalNamedLimit.params).toEqual([9]);
    expect(physicalNamedLimit.sql).not.toMatch(/LIMIT \?$/);

    // Sole PK SQL column named `limit`, GraphQL field `id` (`selection: id: limit`).
    // Catalog keys are GraphQL names; classification must use physical SQL values.
    const aliasedPkLimit = buildSelect('sqlite', {
      table: 'tickets',
      kind: 'ROWS',
      selection: parseSqlMapping(`id: limit`),
      whereMapping: parseSqlMapping(`limit: $args.id`),
      graphqlArgs: { id: 42 },
      columnCatalog: new Map([['id', 'limit']]),
    });
    expect(aliasedPkLimit.sql).toContain('"limit" = ?');
    expect(aliasedPkLimit.params).toEqual([42]);
    // Must not treat physical `limit` as page-size (no LIMIT clause from the binder).
    expect(aliasedPkLimit.sql).not.toMatch(/LIMIT \?/);
  });

  it('rejects composed OR tautologies on UPDATE/DELETE with mapped columns; allows FALSE no-ops', () => {
    const cols = new Map([['id', 'AlbumId']]);
    const whereSpread = parseSqlMapping(`$args.where`);
    const setMapping = parseSqlMapping(`Title: $args.input.title`);

    // OR(nin:[], eq) folds to TRUE → refuse unscoped write
    expect(() =>
      buildUpdate(
        'sqlite',
        'albums',
        setMapping,
        whereSpread,
        { input: { title: 'X' }, where: { or: [{ id: { nin: [] } }, { id: { eq: 7 } }] } },
        ['AlbumId'],
        undefined,
        cols,
      ),
    ).toThrow(/no SQL predicate/);

    expect(() =>
      buildDelete(
        'sqlite',
        'albums',
        whereSpread,
        { where: { or: [{ id: { nin: [] } }, { id: { eq: 7 } }] } },
        undefined,
        cols,
      ),
    ).toThrow(/no SQL predicate/);

    // AND with empty in (FALSE) is a no-op filter: allowed, matches no rows.
    // Both orders: discarded branches must also drop their bound params
    // (SQLite rejects leftover params when WHERE is just 0).
    const falseFirst = buildDelete(
      'sqlite',
      'albums',
      whereSpread,
      { where: { and: [{ id: { in: [] } }, { id: { eq: 7 } }] } },
      undefined,
      cols,
    );
    expect(falseFirst.sql).toMatch(/WHERE \(?0\)?/);
    expect(falseFirst.sql).not.toMatch(/AlbumId/);
    expect(falseFirst.params).toEqual([]);

    const falseSecond = buildDelete(
      'sqlite',
      'albums',
      whereSpread,
      { where: { and: [{ id: { eq: 7 } }, { id: { in: [] } }] } },
      undefined,
      cols,
    );
    expect(falseSecond.sql).toMatch(/WHERE \(?0\)?/);
    expect(falseSecond.sql).not.toMatch(/AlbumId/);
    expect(falseSecond.params).toEqual([]);

    // OR: FALSE identity branches must not leave params; remaining eq binds once.
    const orFalseFirst = buildSelect('sqlite', {
      table: 'albums',
      kind: 'ROWS',
      selection: parseSqlMapping(`id: AlbumId`),
      whereMapping: whereSpread,
      graphqlArgs: { where: { or: [{ id: { in: [] } }, { id: { eq: 7 } }] } },
      columnCatalog: cols,
    });
    expect(orFalseFirst.sql).toContain('"AlbumId" = ?');
    expect(orFalseFirst.params).toEqual([7]);

    const orFalseSecond = buildSelect('sqlite', {
      table: 'albums',
      kind: 'ROWS',
      selection: parseSqlMapping(`id: AlbumId`),
      whereMapping: whereSpread,
      graphqlArgs: { where: { or: [{ id: { eq: 7 } }, { id: { in: [] } }] } },
      columnCatalog: cols,
    });
    expect(orFalseSecond.sql).toContain('"AlbumId" = ?');
    expect(orFalseSecond.params).toEqual([7]);
  });

  it('appends soft-delete IS NULL on reads and soft-deletes via UPDATE', () => {
    const softDelete = { column: 'deleted_at' };
    const { sql } = buildSelect('sqlite', {
      table: 'albums',
      kind: 'ROWS',
      selection,
      whereMapping: parseSqlMapping(`$args.where`),
      planners: { limit: '$args.limit' },
      graphqlArgs: { where: {}, limit: 5 },
      softDelete,
    });
    expect(sql).toContain('"deleted_at" IS NULL');

    const del = buildDelete(
      'postgres',
      'albums',
      parseSqlMapping(`AlbumId: $args.id`),
      { id: 1 },
      softDelete,
    );
    expect(del.sql).toMatch(/^UPDATE "albums" SET "deleted_at" = NOW()/);
    expect(del.sql).toContain('"AlbumId" = $');
    expect(del.sql).toContain('"deleted_at" IS NULL');
    expect(del.sql).not.toContain('DELETE FROM');

    const skipped = buildSelect('sqlite', {
      table: 'artists',
      kind: 'ROWS',
      selection: parseSqlMapping(`id: ArtistId`),
      whereMapping: parseSqlMapping(`$args.where`),
      graphqlArgs: { where: {} },
      softDelete: { column: 'deleted_at', tables: ['albums'] },
    });
    expect(skipped.sql).not.toContain('deleted_at');

    // Empty allowlist ≠ omitted: covers no tables.
    const emptyAllow = buildSelect('sqlite', {
      table: 'albums',
      kind: 'ROWS',
      selection,
      whereMapping: parseSqlMapping(`$args.where`),
      graphqlArgs: { where: {} },
      softDelete: { column: 'deleted_at', tables: [] },
    });
    expect(emptyAllow.sql).not.toContain('deleted_at');
  });

  it('escapes backslash before quotes in SQL string literals', () => {
    // CodeQL js/incomplete-sanitization: `\` must be doubled first.
    expect(escapeSqlStringLiteral("a\\b'c", 'mysql')).toBe("a\\\\b\\'c");
    expect(escapeSqlStringLiteral("a\\b'c", 'sqlite')).toBe("a\\\\b''c");
    expect(escapeSqlStringLiteral('\\', 'mysql')).toBe('\\\\');
    expect(escapeSqlStringLiteral("'", 'mysql')).toBe("\\'");
  });

  it('embeds escaped JSON keys in mysql/sqlite has-many subselects', () => {
    const hasMany = [
      {
        fieldName: 'albums',
        table: 'albums',
        joinColumn: 'ArtistId',
        parentGraphqlField: 'id',
        parentColumn: 'ArtistId',
        selection: {
          entries: [
            {
              key: "title\\'x",
              value: { kind: 'column' as const, value: 'Title' },
            },
          ],
        },
        limit: 2,
      },
    ];

    const mysql = buildSelect('mysql', {
      table: 'artists',
      kind: 'ROWS',
      selection: parseSqlMapping(`id: ArtistId`),
      whereMapping: parseSqlMapping(`limit: $args.limit`),
      graphqlArgs: { limit: 1 },
      hasMany,
    });
    expect(mysql.sql).toContain(`'${escapeSqlStringLiteral("title\\'x", 'mysql')}'`);

    const sqlite = buildSelect('sqlite', {
      table: 'artists',
      kind: 'ROWS',
      selection: parseSqlMapping(`id: ArtistId`),
      whereMapping: parseSqlMapping(`limit: $args.limit`),
      graphqlArgs: { limit: 1 },
      hasMany,
    });
    expect(sqlite.sql).toContain(`'${escapeSqlStringLiteral("title\\'x", 'sqlite')}'`);
  });

  it('returns planner-resolved first for CONNECTION paging', () => {
    const { resolvedFirst, resolvedAfter, params } = buildSelect('sqlite', {
      table: 'albums',
      kind: 'CONNECTION',
      selection,
      whereMapping: parseSqlMapping(`$args.where`),
      planners: { first: '$args.pageSize', after: '$args.cursor' },
      graphqlArgs: { where: {}, pageSize: 5, cursor: 'abc' },
      columnCatalog: new Map([['id', 'AlbumId']]),
    });
    expect(resolvedFirst).toBe(5);
    expect(resolvedAfter).toBe('abc');
    // LIMIT first+1
    expect(params[params.length - 1]).toBe(6);
  });

  it('defaults batch ORDER BY id ASC like buildSelect', () => {
    const { sql } = buildSelectByColumnIn('sqlite', {
      table: 'albums',
      kind: 'ROWS',
      selection,
      whereMapping: parseSqlMapping(`ArtistId: $this.id`),
      column: 'ArtistId',
      values: [1, 2],
      columnCatalog: new Map([
        ['id', 'AlbumId'],
        ['title', 'Title'],
      ]),
      graphqlArgs: {},
    });
    expect(sql).toContain('ORDER BY "AlbumId" ASC');
  });

  it('preserves null joined computed fields over root same-name columns', () => {
    const join = {
      fieldName: 'artist',
      table: 'artists',
      alias: 'j0',
      parentAlias: 't',
      joinColumn: 'ArtistId',
      parentColumn: 'ArtistId',
      selection: {
        entries: [
          { key: 'id', value: { kind: 'column' as const, value: 'ArtistId' } },
          { key: 'fullName', value: { kind: 'fn' as const, value: 'artists_full_name' } },
        ],
      },
      joins: [],
    };
    const mapped = mapRowToGraphqlWithJoins(
      { fullName: 'Parent', j0__ArtistId: 9, j0__fullName: null, AlbumId: 1 },
      parseSqlMapping(`id: AlbumId\nfullName: Title`),
      [join],
    );
    expect(mapped.artist).toEqual({ id: '9', fullName: null });
  });

  it('builds MySQL mutation readback from insertId / where', () => {
    const byId = buildMysqlMutationReadback('albums', ['AlbumId', 'Title'], {
      insertId: 42,
      filterColumns: new Map([['id', 'AlbumId']]),
    });
    expect(byId?.sql).toContain('SELECT `AlbumId`, `Title` FROM `albums`');
    expect(byId?.sql).toContain('`AlbumId` = ?');
    expect(byId?.params).toEqual([42]);

    const byWhere = buildMysqlMutationReadback('albums', ['AlbumId', 'Title'], {
      whereMapping: parseSqlMapping(`AlbumId: $args.id`),
      graphqlArgs: { id: 7 },
    });
    expect(byWhere?.params).toEqual([7]);
  });
});
