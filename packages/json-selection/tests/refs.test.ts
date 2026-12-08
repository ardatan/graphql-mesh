import {
  joinKeyFieldFromBatchJsonSelection,
  topLevelJsonSelectionArgNames,
} from '../src/refs/index.js';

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
