import { describe, expect, it } from '@jest/globals';
import { decodeMessage, encodeMessage } from '../src/protobuf/codec.js';
import { parseMapping } from '../src/protobuf/mapping.js';

describe('protobuf mapping + codec', () => {
  it('roundtrips MovieRequest-like body', () => {
    const fields = parseMapping(`
      1(message): input.movie {
        2(int64): year
        6(enum{UNSPECIFIED=0,ACTION=1,DRAMA=2}): genre
      }
    `);
    const bytes = encodeMessage(fields, {
      input: { movie: { year: 2015, genre: 'DRAMA' } },
    });
    expect(bytes.length).toBeGreaterThan(0);
    const decoded = decodeMessage(
      parseMapping(`
        1(message): movie {
          2(int64): year
          6(enum{UNSPECIFIED=0,ACTION=1,DRAMA=2}): genre
        }
      `),
      bytes,
    );
    expect(decoded.movie.year).toBe(2015);
    expect(decoded.movie.genre).toBe('DRAMA');
  });

  it('parses repeated message selection', () => {
    const fields = parseMapping(`
      1(repeated message): result {
        1(string): name
        2(int64): year
      }
    `);
    expect(fields[0].type.kind).toBe('repeated');
    expect(fields[0].fields?.[0].bind).toBe('name');
  });

  it('parses GraphQL-field-first binds with # comments in skipWs gaps', () => {
    const fields = parseMapping(`
      title# before colon
      :# after colon
      1# before paren
      (string)
      year: # mid
      2(int64)
    `);
    expect(fields.map(f => ({ bind: f.bind, id: f.id }))).toEqual([
      { bind: 'title', id: 1 },
      { bind: 'year', id: 2 },
    ]);
  });

  it('skips # documentation comments', () => {
    const fields = parseMapping(`
      # Encode GraphQL field arguments into the protobuf request message.
      1(message): input.movie {
        # year is int64 on the wire
        2(int64): year
      }
    `);
    expect(fields).toHaveLength(1);
    expect(fields[0].fields?.[0].bind).toBe('year');
  });

  it('resolves $args message binds as child roots', () => {
    const fields = parseMapping(`1(message): $args.input { 1(string): name }`);
    const bytes = encodeMessage(fields, { input: { name: 'Ada' } });
    const decoded = decodeMessage(parseMapping(`1(message): input { 1(string): name }`), bytes);
    expect(decoded.input.name).toBe('Ada');
  });

  it('preserves empty-message presence when bind is {}', () => {
    const fields = parseMapping(`1(message): input { 1(string): name }`);
    const bytes = encodeMessage(fields, { input: {} });
    expect(bytes.length).toBeGreaterThan(0);
    const decoded = decodeMessage(fields, bytes);
    expect(decoded.input).toEqual({ name: '' });
  });

  it('encodes bool map keys from Object.entries strings', () => {
    const fields = parseMapping(`1(map<bool,string>): flags`);
    const bytes = encodeMessage(fields, { flags: { true: 'yes', false: 'no' } });
    const decoded = decodeMessage(fields, bytes);
    expect(decoded.flags.true ?? decoded.flags[true as any]).toBe('yes');
    expect(decoded.flags.false ?? decoded.flags[false as any]).toBe('no');
  });

  it('decodes packed repeated int32', () => {
    // tag 1, wire 2 → 0x0a; length 2; values 1, 2
    const bytes = Uint8Array.from([0x0a, 0x02, 0x01, 0x02]);
    const decoded = decodeMessage(parseMapping(`1(repeated int32): values`), bytes);
    expect(decoded.values).toEqual([1, 2]);
  });

  it('decodes signed int32/int64 from varint two’s complement', () => {
    const fields = parseMapping(`1(int32): a 2(int64): b`);
    const bytes = encodeMessage(fields, { a: -1, b: -2 });
    const decoded = decodeMessage(fields, bytes);
    expect(decoded.a).toBe(-1);
    expect(decoded.b).toBe(-2);
  });

  it('materializes proto3 scalar defaults for absent implicit-presence fields', () => {
    const decoded = decodeMessage(
      parseMapping(`1(bool): enabled 2(string): name 3(int32): count`),
      new Uint8Array(),
    );
    expect(decoded).toEqual({ enabled: false, name: '', count: 0 });
  });

  it('leaves absent explicit optional scalars undefined (presence)', () => {
    const fields = parseMapping(`1(optional bool): enabled 2(optional string): name`);
    expect(fields[0].presence).toBe('explicit');
    const absent = decodeMessage(fields, new Uint8Array());
    expect(absent).toEqual({});
    expect(absent.enabled).toBeUndefined();
    expect(absent.name).toBeUndefined();
    const present = decodeMessage(fields, encodeMessage(fields, { enabled: false, name: '' }));
    expect(present.enabled).toBe(false);
    expect(present.name).toBe('');
  });

  it('roundtrips sint32 ZigZag', () => {
    const fields = parseMapping(`1(sint32): n`);
    const bytes = encodeMessage(fields, { n: -1 });
    expect(Array.from(bytes)).toEqual([0x08, 0x01]);
    expect(decodeMessage(fields, bytes).n).toBe(-1);
  });

  it('parses map<message> nested fields without dropping map kind', () => {
    const fields = parseMapping(`1(map<string,message>): movies { 1(string): name }`);
    expect(fields[0].type.kind).toBe('map');
    if (fields[0].type.kind === 'map') {
      expect(fields[0].type.value.kind).toBe('message');
    }
  });

  it('resolves message& self-refs and round-trips nested recursion', () => {
    const fields = parseMapping(`
      1(string): name
      2(message&): child
    `);
    expect(fields[1].fields).toBe(fields);
    const bytes = encodeMessage(fields, {
      name: 'a',
      child: { name: 'b', child: { name: 'c' } },
    });
    expect(decodeMessage(fields, bytes)).toEqual({
      name: 'a',
      child: { name: 'b', child: { name: 'c' } },
    });
  });

  it('rejects truncated packed repeated payloads', () => {
    const fields = parseMapping(`1(repeated int32): values`);
    // Tag 1 wire-len, length=2, but only one payload byte → truncated.
    const truncated = Uint8Array.from([0x0a, 0x02, 0x01]);
    expect(() => decodeMessage(fields, truncated)).toThrow(/Truncated packed|Invalid packed/);
  });

  it('rejects truncated length-delimited string payloads', () => {
    const fields = parseMapping(`1(string): name`);
    // Tag 1 wire-len, length=5, but only one payload byte → truncated.
    const truncated = Uint8Array.from([0x0a, 0x05, 0x78]);
    expect(() => decodeMessage(fields, truncated)).toThrow(/Truncated length-delimited/);
  });

  it('roundtrips high field number tags without sign overflow', () => {
    const fieldId = 536_870_911; // largest valid protobuf field number
    const fields = parseMapping(`${fieldId}(string): value`);
    const bytes = encodeMessage(fields, { value: 'hi' });
    expect(decodeMessage(fields, bytes).value).toBe('hi');
  });

  it('stores map key __proto__ as own property (null prototype map)', () => {
    const fields = parseMapping(`1(map<string,string>): data`);
    const data = Object.create(null) as Record<string, string>;
    data.__proto__ = 'own-key';
    const bytes = encodeMessage(fields, { data });
    const decoded = decodeMessage(fields, bytes);
    expect(Object.prototype.hasOwnProperty.call(decoded.data, '__proto__')).toBe(true);
    expect(decoded.data.__proto__).toBe('own-key');
    expect(({} as Record<string, string>).__proto__).not.toBe('own-key');
  });

  it('merges repeated singular message occurrences into one child object', () => {
    const fields = parseMapping(`
      1(message): child {
        1(int32): a
        2(int32): b
      }
    `);
    const bytes = Uint8Array.from([0x0a, 0x02, 0x08, 0x01, 0x0a, 0x02, 0x10, 0x02]);
    expect(decodeMessage(fields, bytes)).toEqual({ child: { a: 1, b: 2 } });
  });

  it('concatenates repeated fields when merging singular message occurrences', () => {
    const fields = parseMapping(`
      1(message): child {
        1(repeated int32): values
      }
    `);
    // First occurrence encodes values=[1]; second is an empty child message.
    // Empty repeated arrays from the later decode must not wipe earlier values.
    const bytes = Uint8Array.from([0x0a, 0x02, 0x08, 0x01, 0x0a, 0x00]);
    expect(decodeMessage(fields, bytes)).toEqual({ child: { values: [1] } });
  });

  it('duplicate map keys last-win (no recursive merge of message values)', () => {
    const fields = parseMapping(`
      1(message): child {
        1(map<string,message>): data {
          1(int32): a
          2(int32): b
        }
      }
    `);
    // Two child occurrences both set data.x — later message value replaces earlier entirely.
    const first = encodeMessage(fields, { child: { data: { x: { a: 1 } } } });
    const second = encodeMessage(fields, { child: { data: { x: { b: 2 } } } });
    const merged = new Uint8Array(first.length + second.length);
    merged.set(first, 0);
    merged.set(second, first.length);
    expect(decodeMessage(fields, merged)).toEqual({
      child: { data: { x: { a: 0, b: 2 } } },
    });
  });

  it('last encoded scalar wins when merging singular message occurrences', () => {
    const fields = parseMapping(`
      1(message): child {
        1(int32): a
      }
    `);
    // Two child occurrences: a=1 then a=0 — explicit 0 must replace 1.
    const bytes = Uint8Array.from([0x0a, 0x02, 0x08, 0x01, 0x0a, 0x02, 0x08, 0x00]);
    expect(decodeMessage(fields, bytes)).toEqual({ child: { a: 0 } });
  });

  it('last encoded optional false wins when merging singular message occurrences', () => {
    const fields = parseMapping(`
      1(message): child {
        1(optional bool): enabled
      }
    `);
    // enabled=true then enabled=false on the wire.
    const bytes = Uint8Array.from([0x0a, 0x02, 0x08, 0x01, 0x0a, 0x02, 0x08, 0x00]);
    expect(decodeMessage(fields, bytes)).toEqual({ child: { enabled: false } });
  });

  it('merges bytes as last-value-wins scalars (not recursive objects)', () => {
    const fields = parseMapping(`
      1(message): child {
        1(bytes): data
      }
    `);
    const first = encodeMessage(fields, { child: { data: Buffer.from([1]) } });
    const second = encodeMessage(fields, { child: { data: Buffer.from([2]) } });
    const merged = new Uint8Array(first.length + second.length);
    merged.set(first, 0);
    merged.set(second, first.length);
    const decoded = decodeMessage(fields, merged);
    expect(Buffer.isBuffer(decoded.child.data)).toBe(true);
    expect([...decoded.child.data]).toEqual([2]);
  });

  it('applies implicit defaults inside repeated message elements', () => {
    const fields = parseMapping(`
      1(repeated message): result {
        1(string): name
        2(int64): year
      }
    `);
    // One element with only name on the wire — year must default to 0.
    const bytes = encodeMessage(fields, { result: [{ name: 'Solo' }] });
    expect(decodeMessage(fields, bytes)).toEqual({
      result: [{ name: 'Solo', year: 0 }],
    });
  });

  it('applies implicit defaults inside map message values', () => {
    const fields = parseMapping(`
      1(map<string,message>): movies {
        1(string): name
        2(int32): year
      }
    `);
    const bytes = encodeMessage(fields, { movies: { a: { name: 'A' } } });
    expect(decodeMessage(fields, bytes).movies.a).toEqual({ name: 'A', year: 0 });
  });

  it('keeps __proto__ map keys through singular message merges', () => {
    const fields = parseMapping(`
      1(message): child {
        1(map<string,string>): data
      }
    `);
    const first = encodeMessage(fields, { child: { data: { keep: 'a' } } });
    const protoMap = Object.create(null) as Record<string, string>;
    protoMap.__proto__ = 'own-key';
    const second = encodeMessage(fields, { child: { data: protoMap } });
    const merged = new Uint8Array(first.length + second.length);
    merged.set(first, 0);
    merged.set(second, first.length);
    const decoded = decodeMessage(fields, merged);
    expect(Object.prototype.hasOwnProperty.call(decoded.child.data, '__proto__')).toBe(true);
    expect(decoded.child.data.__proto__).toBe('own-key');
    expect(decoded.child.data.keep).toBe('a');
  });

  it('maps negative enum wire values to names (signed int32)', () => {
    const fields = parseMapping(`1(enum{UNKNOWN=-1,OK=0}): status`);
    const bytes = encodeMessage(fields, { status: 'UNKNOWN' });
    expect(decodeMessage(fields, bytes).status).toBe('UNKNOWN');
  });

  it('relative dual parentYear|requestYear: encodes from parent when present', () => {
    const fields = parseMapping(`
      1(message): $this.input {
        2(int64): parentYear|requestYear
      }
    `);
    const bytes = encodeMessage(
      fields,
      { input: { requestYear: 1999 } },
      { input: { requestYear: 1999 } },
      { input: { parentYear: 2024 } },
    );
    expect(decodeMessage(parseMapping(`1(message): input { 2(int64): year }`), bytes)).toEqual({
      input: { year: 2024 },
    });
  });

  it('relative dual parentYear|requestYear: encodes from args when parent path missing', () => {
    const fields = parseMapping(`
      1(message): $this.input {
        2(int64): parentYear|requestYear
      }
    `);
    const bytes = encodeMessage(
      fields,
      { input: { requestYear: 1999 } },
      { input: { requestYear: 1999 } },
      { id: 'movie-1' },
    );
    expect(decodeMessage(parseMapping(`1(message): input { 2(int64): year }`), bytes)).toEqual({
      input: { year: 1999 },
    });
  });

  it('dual $this.parent|$args.arg: prefers parent id over args.requestId', () => {
    const fields = parseMapping(`1(string): $this.id|$args.requestId`);
    const bytes = encodeMessage(
      fields,
      { requestId: 'from-args' },
      { requestId: 'from-args' },
      { id: 'from-parent' },
    );
    expect(decodeMessage(parseMapping(`1(string): value`), bytes).value).toBe('from-parent');
  });

  it('dual $this.id|$args.requestId: empty parent falls back to args.requestId', () => {
    const fields = parseMapping(`1(string): $this.id|$args.requestId`);
    const bytes = encodeMessage(fields, { requestId: 'from-args' }, { requestId: 'from-args' }, {});
    expect(decodeMessage(parseMapping(`1(string): value`), bytes).value).toBe('from-args');
  });

  it('dual $this.petId|$args.friendId: missing parent key uses args.friendId', () => {
    const fields = parseMapping(`1(string): $this.petId|$args.friendId`);
    const bytes = encodeMessage(
      fields,
      { friendId: 'from-args' },
      { friendId: 'from-args' },
      { other: 'x' },
    );
    expect(decodeMessage(parseMapping(`1(string): value`), bytes).value).toBe('from-args');
  });

  it('dual $this.petId|$args.friendId: parent petId wins over args', () => {
    const fields = parseMapping(`1(string): $this.petId|$args.friendId`);
    const bytes = encodeMessage(
      fields,
      { friendId: 'from-args' },
      { friendId: 'from-args' },
      { petId: 'from-parent' },
    );
    expect(decodeMessage(parseMapping(`1(string): value`), bytes).value).toBe('from-parent');
  });

  it('preserves repeated for unbound nested message blocks', () => {
    const fields = parseMapping(`
      1(repeated message): {
        1(int32): value
      }
    `);
    expect(fields[0].type.kind).toBe('repeated');
    // Two wire occurrences must not merge into one object when type stays repeated.
    const two = Uint8Array.from([0x0a, 0x02, 0x08, 0x01, 0x0a, 0x02, 0x08, 0x02]);
    expect(decodeMessage(fields, two)._1).toEqual([{ value: 1 }, { value: 2 }]);
  });

  it('rejects truncated fixed32 inside a nested message boundary', () => {
    // 1(message): child { 1(fixed32): n } truncated to 1 value byte, then parent 2(fixed32).
    const fields = parseMapping(`
      1(message): child {
        1(fixed32): n
      }
      2(fixed32): pad
    `);
    const truncated = Uint8Array.from([0x0a, 0x01, 0x0d, 0x15, 0x00, 0x00, 0x00]);
    expect(() => decodeMessage(fields, truncated)).toThrow(/Truncated fixed/);
  });

  it('rejects unterminated and overlong varints', () => {
    const fields = parseMapping(`1(int32): n`);
    const unterminated = Uint8Array.from([0x08, 0xff, 0xff, 0xff]);
    expect(() => decodeMessage(fields, unterminated)).toThrow(/Truncated varint/);
    const overlong = Uint8Array.from([
      0x08, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff,
    ]);
    expect(() => decodeMessage(fields, overlong)).toThrow(/Invalid varint|tenth byte/);
  });

  it('nested relative dual prefers args arm when outer $this falls back', () => {
    const fields = parseMapping(`
      1(message): $this.input|$args.request {
        2(int64): parentYear|requestYear
      }
    `);
    const bytes = encodeMessage(
      fields,
      { request: { requestYear: 2024, parentYear: 7 } },
      { request: { requestYear: 2024, parentYear: 7 } },
      {}, // parent lacks input
    );
    expect(decodeMessage(parseMapping(`1(message): input { 2(int64): year }`), bytes)).toEqual({
      input: { year: 2024 },
    });
  });

  it('forwards dualPrefer through repeated message elements', () => {
    const fields = parseMapping(`
      1(repeated message): $this.input|$args.request {
        2(int64): parentYear|requestYear
      }
    `);
    const bytes = encodeMessage(
      fields,
      {
        request: [
          { requestYear: 2024, parentYear: 7 },
          { requestYear: 2025, parentYear: 8 },
        ],
      },
      {
        request: [
          { requestYear: 2024, parentYear: 7 },
          { requestYear: 2025, parentYear: 8 },
        ],
      },
      {},
    );
    expect(
      decodeMessage(parseMapping(`1(repeated message): items { 2(int64): year }`), bytes),
    ).toEqual({
      items: [{ year: 2024 }, { year: 2025 }],
    });
  });

  it('forwards dualPrefer through message-valued map entries', () => {
    const fields = parseMapping(`
      1(map<string,message>): $this.input|$args.request {
        2(int64): parentYear|requestYear
      }
    `);
    const bytes = encodeMessage(
      fields,
      { request: { a: { requestYear: 2024, parentYear: 7 } } },
      { request: { a: { requestYear: 2024, parentYear: 7 } } },
      {},
    );
    expect(
      decodeMessage(parseMapping(`1(map<string,message>): items { 2(int64): year }`), bytes),
    ).toEqual({
      items: { a: { year: 2024 } },
    });
  });

  it('parses GraphQL-field-first selection syntax (nested, repeated, enum, optional, @Name, message&)', () => {
    const argsFields = parseMapping(`
      1(message): $args.input.movie {
        1(string): name
        2(int64): year
        6(enum{UNSPECIFIED=0,ACTION=1,DRAMA=2}): genre
      }
    `);
    const bytes = encodeMessage(argsFields, {
      input: { movie: { name: 'Arrival', year: 2016, genre: 'DRAMA' } },
    });

    const selectionFields = parseMapping(`
      # GraphQL-field-first selection (Thrift/SQL/Mongo/Connect order)
      movie: 1(message) {
        name: 1(string)
        year: 2(int64)
        note: 3(optional string)
        genre: 6(enum{UNSPECIFIED=0,ACTION=1,DRAMA=2})
      }
    `);
    const decoded = decodeMessage(selectionFields, bytes);
    expect(decoded).toEqual({
      movie: { name: 'Arrival', year: 2016, genre: 'DRAMA' },
    });
    expect(decoded.movie.note).toBeUndefined();
  });

  it('parses GraphQL-field-first hoisted @Name defs, repeated, map, and message& cycles', () => {
    const fields = parseMapping(`
      @Leaf {
        n: 1(int32)
      }
      left: 1(message@Leaf)
      right: 2(repeated message@Leaf)
      byKey: 3(map<string,message@Leaf>)
      next: 4(message&)
    `);
    const value = {
      left: { n: 1 },
      right: [{ n: 2 }, { n: 3 }],
      byKey: { a: { n: 4 } },
      next: {
        left: { n: 5 },
        right: [],
        byKey: {},
      },
    };
    const bytes = encodeMessage(fields, value);
    expect(decodeMessage(fields, bytes)).toEqual(value);
  });

  it('parses compact single-line GraphQL-field-first selection and accepts legacy wire-id-first', () => {
    const compactNew = parseMapping(`result: 1(repeated message){name:1(string) year:2(int64)}`);
    const legacyOld = parseMapping(
      `1(repeated message): result { 1(string): name 2(int64): year }`,
    );
    expect(compactNew).toEqual(legacyOld);
    const bytes = encodeMessage(legacyOld, { result: [{ name: 'Dune', year: 2021 }] });
    expect(decodeMessage(compactNew, bytes)).toEqual({
      result: [{ name: 'Dune', year: 2021 }],
    });
  });
});

describe('resolveHttpUrl', () => {
  it('appends RPC path to pathname and preserves query', async () => {
    const { resolveHttpUrl } = await import('../src/protobuf/dial.js');
    expect(resolveHttpUrl('https://example.test/twirp?token=x', 'Example', 'GetMovies')).toBe(
      'https://example.test/twirp/Example/GetMovies?token=x',
    );
    expect(resolveHttpUrl('https://example.test/twirp', 'Example', 'GetMovies')).toBe(
      'https://example.test/twirp/Example/GetMovies',
    );
  });
});
