import { odataEntityKeyHttpPath, odataKeyLiteralNeedsQuotes } from '../src/odataEntityKeyPath.js';

describe('odataEntityKeyHttpPath', () => {
  it('defaults to path / EntitySet/{key}/ form', () => {
    expect(
      odataEntityKeyHttpPath({
        entitySetName: 'ProductSet',
        keyField: 'ProductID',
        keyRoot: 'args',
      }),
    ).toBe('/ProductSet/{$args.ProductID}/');
  });

  it('emits parentheses string keys for SAP / OData protocol form', () => {
    expect(
      odataEntityKeyHttpPath({
        entitySetName: 'ProductSet',
        keyField: 'ProductID',
        keyRoot: 'args',
        identifierFieldTypeRef: 'Edm.String',
        format: 'parentheses',
      }),
    ).toBe("/ProductSet('{$args.ProductID}')");
  });

  it('emits unquoted parentheses for numeric Edm types', () => {
    expect(
      odataEntityKeyHttpPath({
        entitySetName: 'Orders',
        keyField: 'OrderId',
        keyRoot: 'this',
        identifierFieldTypeRef: 'Edm.Int32',
        format: 'parentheses',
      }),
    ).toBe('/Orders({$this.OrderId})');
  });

  it('omits trailing slash on path format when requested (nav basePath)', () => {
    expect(
      odataEntityKeyHttpPath({
        entitySetName: 'ProductSet',
        keyField: 'ProductID',
        keyRoot: 'this',
        format: 'path',
        trailingSlash: false,
      }),
    ).toBe('/ProductSet/{$this.ProductID}');
  });
});

describe('odataKeyLiteralNeedsQuotes', () => {
  it('quotes String and Guid; leaves Int unquoted', () => {
    expect(odataKeyLiteralNeedsQuotes('Edm.String')).toBe(true);
    expect(odataKeyLiteralNeedsQuotes('Edm.Guid')).toBe(true);
    expect(odataKeyLiteralNeedsQuotes('Edm.Int32')).toBe(false);
    expect(odataKeyLiteralNeedsQuotes(undefined)).toBe(true);
  });
});
