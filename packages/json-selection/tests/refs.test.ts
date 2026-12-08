import { stableBatchArgsIdentity, stableIdLikeBatchIdentity } from '../src/batch/identity.js';
import { materializeBatchProxies, projectBatchVar } from '../src/batch/project.js';
import { chunkByMaxSize, validateBatchMaxSize } from '../src/batch/settings.js';
import {
  batchFieldPathsFromConnectHttp,
  collectConnectHttpMappingStrings,
  connectHttpMappingReferencesVar,
} from '../src/connect/httpMappings.js';
import { deepGetPath } from '../src/path/deepGet.js';
import { topLevelJsonSelectionArgNames } from '../src/refs/args.js';
import {
  batchFieldPathsFromJsonSelection,
  joinKeyFieldFromBatchJsonSelection,
  preferBatchLeafPaths,
} from '../src/refs/batch.js';
import { selectionIncludesOutputPath } from '../src/refs/selectionOutputs.js';
import { lookupVar } from '../src/selection.js';

describe('topLevelJsonSelectionArgNames', () => {
  it('extracts keys from braced and unbraced selections', () => {
    expect(topLevelJsonSelectionArgNames('id: $this.id')).toEqual(['id']);
    expect(topLevelJsonSelectionArgNames('{ unknown: $this.id }')).toEqual(['unknown']);
    expect(topLevelJsonSelectionArgNames('ids: $batch.authorId locales: $batch.locale')).toEqual([
      'ids',
      'locales',
    ]);
  });

  it('ignores nested object keys', () => {
    expect(topLevelJsonSelectionArgNames('{ outer: { inner: $this.id } }')).toEqual(['outer']);
  });
});

describe('joinKeyFieldFromBatchJsonSelection', () => {
  it('infers unambiguous $batch join keys including single-field braces', () => {
    expect(joinKeyFieldFromBatchJsonSelection('ids: $batch.authorId')).toBe('authorId');
    expect(joinKeyFieldFromBatchJsonSelection('inputs: $batch { authorId }')).toBe('authorId');
    expect(joinKeyFieldFromBatchJsonSelection('inputs: $batch.author { id }')).toBe('author.id');
    expect(
      joinKeyFieldFromBatchJsonSelection('inputs: $batch { authorId locale }'),
    ).toBeUndefined();
    expect(joinKeyFieldFromBatchJsonSelection('inputs: $batch.author { id name }')).toBeUndefined();
  });
});

describe('batchFieldPathsFromJsonSelection + projectBatchVar', () => {
  it('collects every $batch field path', () => {
    expect(batchFieldPathsFromJsonSelection('ids: $batch.authorId locales: $batch.locale')).toEqual(
      ['authorId', 'locale'],
    );
    expect(batchFieldPathsFromJsonSelection('inputs: $batch { authorId locale }').sort()).toEqual([
      'authorId',
      'locale',
    ]);
    expect(batchFieldPathsFromJsonSelection('ids: $batch["id"]')).toEqual(['id']);
    expect(batchFieldPathsFromJsonSelection("ids: $batch['org']['id']")).toEqual(['org.id']);
    expect(batchFieldPathsFromJsonSelection('inputs: $batch { key: organization.id }')).toEqual([
      'organization.id',
    ]);
  });

  it('projects null-prototype nested maps from inline _entities literals', () => {
    const parents = [
      Object.assign(Object.create(null), {
        organization: Object.assign(Object.create(null), { id: 'a' }),
      }),
      Object.assign(Object.create(null), {
        organization: Object.assign(Object.create(null), { id: 'b' }),
      }),
    ];
    const batch = projectBatchVar(parents);
    expect(
      lookupVar('$batch.organization.id', {
        args: {},
        thisValue: {},
        env: {},
        context: {},
        batch,
      }),
    ).toEqual(['a', 'b']);
  });

  it('preserves Date when materializing non-batch body fields', () => {
    const when = new Date('2020-01-01T00:00:00.000Z');
    expect(JSON.parse(JSON.stringify(materializeBatchProxies({ sentAt: when })))).toEqual({
      sentAt: '2020-01-01T00:00:00.000Z',
    });
  });

  it('projects $batch.field across parent objects and does not fall back to $this', () => {
    const batch = projectBatchVar([{ id: '1' }, { id: '2' }]);
    expect(
      lookupVar('$batch.id', { args: {}, thisValue: { id: 'solo' }, env: {}, context: {}, batch }),
    ).toEqual(['1', '2']);
    expect(
      lookupVar('$batch.id', { args: {}, thisValue: { id: 'solo' }, env: {}, context: {} }),
    ).toBeUndefined();
  });

  it('projects nested $batch.organization.id per representation', () => {
    const batch = projectBatchVar([{ organization: { id: 'a' } }, { organization: { id: 'b' } }]);
    expect(
      lookupVar('$batch.organization.id', {
        args: {},
        thisValue: {},
        env: {},
        context: {},
        batch,
      }),
    ).toEqual(['a', 'b']);
  });

  it('JSON.stringify of $batch keeps array length when items own length', () => {
    const batch = projectBatchVar([
      { id: 'a', length: 10 },
      { id: 'b', length: 20 },
    ]);
    expect(JSON.parse(JSON.stringify(batch))).toEqual([
      { id: 'a', length: 10 },
      { id: 'b', length: 20 },
    ]);
    expect(
      lookupVar('$batch.length', { args: {}, thisValue: {}, env: {}, context: {}, batch }),
    ).toEqual([10, 20]);
  });

  it('projects own toJSON parent fields before stringify helper', () => {
    const batch = projectBatchVar([
      { id: 'a', toJSON: 'alpha' },
      { id: 'b', toJSON: 'beta' },
    ]);
    expect(
      lookupVar('$batch.toJSON', { args: {}, thisValue: {}, env: {}, context: {}, batch }),
    ).toEqual(['alpha', 'beta']);
    expect(JSON.parse(JSON.stringify(projectBatchVar([{ id: 'a' }, { id: 'b' }])))).toEqual([
      { id: 'a' },
      { id: 'b' },
    ]);
  });

  it('materializes whole batch when items own both length and toJSON', () => {
    const batch = projectBatchVar([
      { id: 'a', length: 10, toJSON: 'alpha' },
      { id: 'b', length: 20, toJSON: 'beta' },
    ]);
    expect(
      lookupVar('$batch.length', { args: {}, thisValue: {}, env: {}, context: {}, batch }),
    ).toEqual([10, 20]);
    expect(
      lookupVar('$batch.toJSON', { args: {}, thisValue: {}, env: {}, context: {}, batch }),
    ).toEqual(['alpha', 'beta']);
    // Direct stringify of the proxy collapses via projected length; HTTP path materializes.
    expect(JSON.parse(JSON.stringify({ inputs: batch }))).toEqual({ inputs: [] });
    expect(JSON.parse(JSON.stringify({ inputs: materializeBatchProxies(batch) }))).toEqual({
      inputs: [
        { id: 'a', length: 10, toJSON: 'alpha' },
        { id: 'b', length: 20, toJSON: 'beta' },
      ],
    });
  });
});

describe('preferBatchLeafPaths + selection output paths', () => {
  it('drops prefixes when a longer leaf exists', () => {
    expect(preferBatchLeafPaths(['author', 'author.id', 'author.name']).sort()).toEqual([
      'author.id',
      'author.name',
    ]);
  });

  it('matches selection output paths including aliases', () => {
    expect(selectionIncludesOutputPath('id: product_id name', 'id')).toBe(true);
    expect(selectionIncludesOutputPath('product_id: id name', 'id')).toBe(false);
    expect(selectionIncludesOutputPath('product_id: data.id name', 'id')).toBe(false);
    expect(selectionIncludesOutputPath('product_id: data.id name', 'product_id')).toBe(true);
    expect(selectionIncludesOutputPath('product_id: $["id"] name', 'id')).toBe(false);
    expect(selectionIncludesOutputPath('product_id: $["id"] name', 'product_id')).toBe(true);
    expect(selectionIncludesOutputPath("product_id: $['id'] name", 'id')).toBe(false);
    expect(selectionIncludesOutputPath('product { id }', 'id')).toBe(false);
    expect(selectionIncludesOutputPath('product { id }', 'product.id')).toBe(true);
    // `$.data { id }` unwraps JSON only; entity output path is still `id`.
    expect(selectionIncludesOutputPath('$.data { id name }', 'id')).toBe(true);
    expect(selectionIncludesOutputPath('$.data { id name }', 'data.id')).toBe(false);
    expect(selectionIncludesOutputPath('items: $.data { id }', 'items.id')).toBe(true);
    expect(selectionIncludesOutputPath('items: $.data { id }', 'id')).toBe(false);
    // Quoted `(` inside `->get("(")` must not swallow the following output `id`.
    expect(selectionIncludesOutputPath('label: $->get("(") id', 'id')).toBe(true);
    expect(selectionIncludesOutputPath('label: $->get("(") id', 'label')).toBe(true);
    expect(selectionIncludesOutputPath("label: $->get('(') id", 'id')).toBe(true);
    expect(selectionIncludesOutputPath('label: $("x{y") id', 'id')).toBe(true);
    expect(selectionIncludesOutputPath('label: $("x{y") id', 'label')).toBe(true);
  });
});

describe('deepGetPath + stableBatchArgsIdentity', () => {
  it('reads dotted paths and rejects dangerous object keys', () => {
    expect(deepGetPath({ a: { b: 1 } }, 'a.b')).toBe(1);
    expect(deepGetPath({ items: [{ id: 'x' }] }, ['items', '0', 'id'])).toBe('x');
    expect(deepGetPath({ __proto__: { polluted: true } }, '__proto__.polluted')).toBeUndefined();
  });

  it('stringifies batch identities with sorted object keys', () => {
    expect(stableBatchArgsIdentity({ b: 1, a: 2 })).toBe(stableBatchArgsIdentity({ a: 2, b: 1 }));
    expect(stableBatchArgsIdentity({ z: 1, a: 'x' })).toBe('{"a":"x","z":1}');
  });

  it('keeps string/number distinct in the shared helper used by Stitch', () => {
    expect(stableBatchArgsIdentity(1)).not.toBe(stableBatchArgsIdentity('1'));
  });

  it('ID-like helper merges 1/"1" without colliding with sentinel-looking strings', () => {
    expect(stableIdLikeBatchIdentity(1)).toBe(stableIdLikeBatchIdentity('1'));
    expect(stableIdLikeBatchIdentity(1)).not.toBe(stableIdLikeBatchIdentity('\0id:1'));
    expect(stableIdLikeBatchIdentity(1)).not.toBe(stableIdLikeBatchIdentity('\0idnum:1'));
    expect(stableIdLikeBatchIdentity(true)).not.toBe(stableIdLikeBatchIdentity('true'));
  });
});

describe('chunkByMaxSize + validateBatchMaxSize', () => {
  it('pages items by maxSize and validates positive integers', () => {
    expect(chunkByMaxSize([1, 2, 3], undefined)).toEqual([[1, 2, 3]]);
    expect(chunkByMaxSize([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
    expect(validateBatchMaxSize(undefined)).toBeUndefined();
    expect(validateBatchMaxSize(2)).toBeUndefined();
    expect(validateBatchMaxSize(0)).toBe('batch.maxSize must be a positive integer');
  });
});

describe('collectConnectHttpMappingStrings', () => {
  it('collects path, queryParams, body, and header value strings', () => {
    expect(
      collectConnectHttpMappingStrings({
        GET: '/products',
        queryParams: 'id: $batch.id',
        body: 'ids: $batch.id',
        headers: [
          { name: 'x', value: '$batch.id' },
          { name: 'y', value: '   ' },
        ],
      }),
    ).toEqual(['/products', 'id: $batch.id', 'ids: $batch.id', '$batch.id']);
  });

  it('detects quoted $batch in URL/header templates but not body string literals', () => {
    expect(connectHttpMappingReferencesVar({ GET: "/products?ids='{$batch.id}'" }, '$batch')).toBe(
      true,
    );
    expect(
      connectHttpMappingReferencesVar(
        { headers: [{ name: 'x', value: "ids='{$batch.id}'" }] },
        '$batch',
      ),
    ).toBe(true);
    expect(connectHttpMappingReferencesVar({ body: '$("literal $batch.id")' }, '$batch')).toBe(
      false,
    );
    // Header JSONSelection literal must not start batching (CONNECT_BATCH_ON_FIELD).
    expect(
      connectHttpMappingReferencesVar(
        { headers: [{ name: 'x', value: '$("literal $batch.id")' }] },
        '$batch',
      ),
    ).toBe(false);
    expect(batchFieldPathsFromConnectHttp({ GET: "/products?ids='{$batch.id}'" })).toEqual(['id']);
    expect(batchFieldPathsFromConnectHttp({ body: '$("literal $batch.id")' })).toEqual([]);
    // Bracket accessors inside placeholders keep quotes for key collection.
    expect(
      batchFieldPathsFromConnectHttp({
        GET: '/p/{$batch["id"]->joinNotNull(",")}',
      }),
    ).toEqual(['id']);
  });
});
