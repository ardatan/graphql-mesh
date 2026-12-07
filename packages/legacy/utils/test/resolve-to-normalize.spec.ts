import { normalizeResolveToArgs, parseResolveToCoordinate } from '../src/resolve-to-normalize.js';

describe('parseResolveToCoordinate', () => {
  it('accepts plain Type.field', () => {
    expect(parseResolveToCoordinate('Query.reviewsByProduct')).toEqual({
      typeName: 'Query',
      fieldName: 'reviewsByProduct',
    });
  });

  it('rejects bare types, argumented fields, and directive forms', () => {
    expect(parseResolveToCoordinate('Query')).toBeNull();
    expect(parseResolveToCoordinate('Query.reviewsByProduct(id:)')).toBeNull();
    expect(parseResolveToCoordinate('@resolveTo')).toBeNull();
    expect(parseResolveToCoordinate('Query.Field.Extra')).toBeNull();
  });
});

describe('normalizeResolveToArgs', () => {
  it('maps short names onto classic fields', () => {
    const { config, errors } = normalizeResolveToArgs(
      {
        subgraph: 'Reviews',
        coordinate: 'Query.reviewsByProduct',
        args: 'productId: $this.id',
      },
      'field Product.reviews',
    );
    expect(errors).toEqual([]);
    expect(config).toMatchObject({
      sourceName: 'Reviews',
      sourceTypeName: 'Query',
      sourceFieldName: 'reviewsByProduct',
      sourceArgs: 'productId: $this.id',
    });
  });

  it('errors when old and new names are both set', () => {
    expect(
      normalizeResolveToArgs({ subgraph: 'A', sourceName: 'A', coordinate: 'Query.x' }, 'field T.f')
        .errors,
    ).toEqual(['@resolveTo on field T.f sets both subgraph and sourceName; use one']);
    expect(
      normalizeResolveToArgs(
        {
          sourceName: 'A',
          coordinate: 'Query.x',
          sourceTypeName: 'Query',
          sourceFieldName: 'x',
        },
        'field T.f',
      ).errors,
    ).toEqual([
      '@resolveTo on field T.f sets both coordinate and sourceTypeName/sourceFieldName; use one',
    ]);
    expect(
      normalizeResolveToArgs(
        {
          sourceName: 'A',
          sourceTypeName: 'Query',
          sourceFieldName: 'x',
          args: {},
          sourceArgs: {},
        },
        'field T.f',
      ).errors,
    ).toEqual(['@resolveTo on field T.f sets both args and sourceArgs; use one']);
  });

  it('keeps additionalArgs without documenting rename', () => {
    const { config, errors } = normalizeResolveToArgs(
      {
        sourceName: 'A',
        sourceTypeName: 'Query',
        sourceFieldName: 'batch',
        additionalArgs: { locale: '{context.locale}' },
      },
      'field T.f',
    );
    expect(errors).toEqual([]);
    expect(config?.additionalArgs).toEqual({ locale: '{context.locale}' });
  });
});
