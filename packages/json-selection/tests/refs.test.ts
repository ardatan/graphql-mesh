import { stableBatchArgsIdentity } from '../src/batch/identity.js';
import { projectBatchVar } from '../src/batch/project.js';
import { chunkByMaxSize, validateBatchMaxSize } from '../src/batch/settings.js';
import { collectConnectHttpMappingStrings } from '../src/connect/httpMappings.js';
import { deepGetPath } from '../src/path/deepGet.js';
import { topLevelJsonSelectionArgNames } from '../src/refs/args.js';
import {
  batchFieldPathsFromJsonSelection,
  joinKeyFieldFromBatchJsonSelection,
} from '../src/refs/batch.js';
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
});
