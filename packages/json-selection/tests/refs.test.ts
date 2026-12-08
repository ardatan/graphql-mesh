import { projectBatchVar } from '../src/batch/project.js';
import {
  batchFieldPathsFromJsonSelection,
  joinKeyFieldFromBatchJsonSelection,
} from '../src/refs/batch.js';
import { topLevelJsonSelectionArgNames } from '../src/refs/args.js';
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
    expect(lookupVar('$batch.id', { args: {}, thisValue: { id: 'solo' }, env: {}, context: {}, batch })).toEqual([
      '1',
      '2',
    ]);
    expect(
      lookupVar('$batch.id', { args: {}, thisValue: { id: 'solo' }, env: {}, context: {} }),
    ).toBeUndefined();
  });
});
