import {
  columnMapFromSelection,
  mapDocumentToGraphql,
  parseMongoMapping,
  projectionFromSelection,
  resolveMappingValue,
} from '../src/mapping.js';

describe('parseMongoMapping', () => {
  it('parses column selection and skips comments', () => {
    const parsed = parseMongoMapping(`
      # User columns
      id: _id
      name: name
      age: age
    `);
    expect(columnMapFromSelection(parsed)).toEqual(
      new Map([
        ['id', '_id'],
        ['name', 'name'],
        ['age', 'age'],
      ]),
    );
  });

  it('parses Connectors-style $record { … } nested picks', () => {
    const parsed = parseMongoMapping(`
      record: $record {
        id: _id
        name: name
      }
      recordId: $_id
    `);
    const record = parsed.entries.find(e => e.key === 'record');
    expect(record?.value).toEqual({ kind: 'pseudo', value: 'record' });
    expect(record?.children?.map(c => c.key)).toEqual(['id', 'name']);
    expect(parsed.entries.find(e => e.key === 'recordId')?.value).toEqual({
      kind: 'pseudo',
      value: '_id',
    });
  });

  it('parses $args / $this, spreads, and nested blocks', () => {
    const parsed = parseMongoMapping(`
      _id: $this.id
      ...$args.where
      address {
        street: address.street
      }
    `);
    expect(parsed.entries[0].value).toEqual({
      kind: 'this',
      value: 'id',
      path: ['id'],
    });
    expect(parsed.entries[1]).toMatchObject({
      spread: true,
      key: '...$args.where',
      value: {
        kind: 'args',
        value: 'where',
        path: ['where'],
      },
    });
    const address = parsed.entries.find(e => e.key === 'address');
    expect(address?.children?.[0].key).toBe('street');
    expect(address?.children?.[0].value).toEqual({
      kind: 'column',
      value: 'address.street',
    });
  });

  it('parses bare $args.where as a whole-value binder', () => {
    const parsed = parseMongoMapping(`$args.where`);
    expect(parsed.entries).toEqual([
      {
        key: '$args.where',
        value: { kind: 'args', value: 'where', path: ['where'] },
      },
    ]);
    expect(
      resolveMappingValue(parsed.entries[0].value, {
        args: { where: { name: { eq: 'Ada' } } },
      }),
    ).toEqual({ name: { eq: 'Ada' } });
  });

  it('builds projection and maps documents', () => {
    const parsed = parseMongoMapping(`
      id: _id
      name: name
      street: address.street
    `);
    expect(projectionFromSelection(parsed)).toEqual({
      _id: 1,
      name: 1,
      'address.street': 1,
    });
    expect(
      mapDocumentToGraphql({ _id: 'abc', name: 'Ada', address: { street: 'Main' } }, parsed),
    ).toEqual({
      id: 'abc',
      name: 'Ada',
      street: 'Main',
    });
  });

  it('hex-stringifies ObjectId elements inside arrays', () => {
    const parsed = parseMongoMapping(`
      id: _id
      friendIds: friendIds
    `);
    const oid = {
      toHexString() {
        return '507f1f77bcf86cd799439011';
      },
    };
    expect(mapDocumentToGraphql({ _id: 'abc', friendIds: [oid, oid] }, parsed)).toEqual({
      id: 'abc',
      friendIds: ['507f1f77bcf86cd799439011', '507f1f77bcf86cd799439011'],
    });
  });

  it('aliases id for recursive docs while keeping embedded _id', () => {
    const parsed = parseMongoMapping(`
      id: _id
      children: children
      address: address
    `);
    const childOid = {
      toHexString() {
        return '507f1f77bcf86cd799439011';
      },
    };
    expect(
      mapDocumentToGraphql(
        {
          _id: 'root',
          children: [{ _id: childOid, name: 'kid', children: [{ _id: 'grand', name: 'g' }] }],
          address: { _id: 'addr1', street: 'Main' },
        },
        parsed,
      ),
    ).toEqual({
      id: 'root',
      children: [
        {
          _id: '507f1f77bcf86cd799439011',
          id: '507f1f77bcf86cd799439011',
          name: 'kid',
          children: [{ _id: 'grand', id: 'grand', name: 'g' }],
        },
      ],
      address: { _id: 'addr1', id: 'addr1', street: 'Main' },
    });
  });

  it('preserves Date scalars and recurses wrappers without _id', () => {
    const parsed = parseMongoMapping(`
      id: _id
      createdAt: createdAt
      meta: meta
    `);
    const createdAt = new Date('2020-01-02T03:04:05.000Z');
    expect(
      mapDocumentToGraphql(
        {
          _id: 'root',
          createdAt,
          meta: { nested: { _id: 'n1', label: 'x' } },
        },
        parsed,
      ),
    ).toEqual({
      id: 'root',
      createdAt,
      meta: { nested: { _id: 'n1', id: 'n1', label: 'x' } },
    });
  });

  it('recurses plain docs that store a _bsontype field name', () => {
    const parsed = parseMongoMapping(`
      id: _id
      meta: meta
    `);
    expect(
      mapDocumentToGraphql(
        {
          _id: 'root',
          meta: { _bsontype: 'metadata', nested: { _id: 'n1', label: 'x' } },
        },
        parsed,
      ),
    ).toEqual({
      id: 'root',
      meta: { _bsontype: 'metadata', nested: { _id: 'n1', id: 'n1', label: 'x' } },
    });
  });

  it('parses numeric discriminator literals', () => {
    const parsed = parseMongoMapping(`kind: 5\nname: name`);
    expect(parsed.entries[0]).toEqual({
      key: 'kind',
      value: { kind: 'literal', value: 5 },
    });
  });

  it('parses exponent notation for numeric discriminator literals', () => {
    const parsed = parseMongoMapping(`kind: 1e-7\nname: name`);
    expect(parsed.entries[0]).toEqual({
      key: 'kind',
      value: { kind: 'literal', value: 1e-7 },
    });
  });

  it('preserves # inside multiline quoted binders when stripping comments', () => {
    const parsed = parseMongoMapping(`label: "north\n#2"\nname: name`);
    expect(parsed.entries[0]?.value).toEqual({ kind: 'literal', value: 'north\n#2' });
    expect(parsed.entries[1]?.key).toBe('name');
  });

  it('parses $env, {$env.*}, {env.*}, {$args.*}, and {args.*} binders', () => {
    const parsed = parseMongoMapping(`
      _id: {$args.id}
      orgId: {args.orgId}
      tenant: $env.TENANT_ID
      region: {$env.REGION}
      legacyRegion: {env.REGION}
      ...{$args.filter}
    `);
    expect(parsed.entries[0]).toEqual({
      key: '_id',
      value: { kind: 'args', value: 'id', path: ['id'] },
    });
    expect(parsed.entries[1]).toEqual({
      key: 'orgId',
      value: { kind: 'args', value: 'orgId', path: ['orgId'] },
    });
    expect(parsed.entries[2]).toEqual({
      key: 'tenant',
      value: { kind: 'env', value: 'TENANT_ID', path: ['TENANT_ID'] },
    });
    expect(parsed.entries[3]).toEqual({
      key: 'region',
      value: { kind: 'env', value: 'REGION', path: ['REGION'] },
    });
    expect(parsed.entries[4]).toEqual({
      key: 'legacyRegion',
      value: { kind: 'env', value: 'REGION', path: ['REGION'] },
    });
    expect(parsed.entries[5]).toEqual({
      key: '...$args.filter',
      value: { kind: 'args', value: 'filter', path: ['filter'] },
      spread: true,
    });
  });
});
