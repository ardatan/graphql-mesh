import { extractResolveToResultFromSelection } from '../../../../../../src/backbone/execute/resolveTo/write';
import { applyResolveToJsonSelection } from '../../../../../../src/backbone/plan/resolveTo/jsonSelection/index';

describe('resolveTo json-unit', () => {
  it('extractResolveToResultFromSelection supports dotted paths', () => {
    expect(
      extractResolveToResultFromSelection(
        { items: [{ id: 'p9', displayName: 'name-p9' }] },
        'items.0',
        {},
      ),
    ).toEqual({ id: 'p9', displayName: 'name-p9' });
  });

  it('applyResolveToJsonSelection maps $batch field lists from parent objects', () => {
    const mapped = applyResolveToJsonSelection(
      'ids: $batch.authorId',
      { root: { authorId: 'a1' }, args: {}, context: {}, env: {} },
      Object.create(null),
      [{ authorId: 'a1' }, { authorId: 'a2' }],
    );
    expect(mapped).toEqual({ ids: ['a1', 'a2'] });
  });

  it('applyResolveToJsonSelection maps $this and $context into arg objects', () => {
    const mapped = applyResolveToJsonSelection('{ id: $this.authorId locale: $context.locale }', {
      root: { authorId: 'p9' },
      args: {},
      context: { locale: 'de' },
      env: {},
    });
    expect(mapped).toEqual({ id: 'p9', locale: 'de' });
  });
});
