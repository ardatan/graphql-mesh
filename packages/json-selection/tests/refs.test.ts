import { topLevelJsonSelectionArgNames } from '../src/refs.js';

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
