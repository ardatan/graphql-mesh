import { buildSchema, parse, type SelectionSetNode } from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';
import { requiresDepsForField } from '../../src/backbone/plan/optimize/requiresMore.js';
import { fieldFetchableOnSubschema } from '../../src/backbone/plan/providesAndAvailability.js';

function fieldNodeNamed(name: string) {
  return (parse(`query { x { ${name} } }`).definitions[0] as any).selectionSet.selections[0]
    .selectionSet.selections[0];
}

function keySelection(fields: string): SelectionSetNode {
  return (parse(`query { x { ${fields} } }`).definitions[0] as any).selectionSet.selections[0]
    .selectionSet;
}

describe('Hive Router #2019 resolvable @key gates for @requires', () => {
  const weightField = fieldNodeNamed('weight');

  it('requiresDepsForField returns [] when the subschema has no resolvable @key', () => {
    const subschema = {
      name: 'stub',
      merge: {
        Product: {
          fields: {
            shippingEstimate: {
              selectionSet: '{ weight }',
              computed: true,
            },
          },
        },
      },
    } as unknown as Subschema;

    const stitchingInfo = {
      mergedTypes: {
        Product: {
          selectionSets: new Map(),
          entryPointSelectionSets: new Map(),
        },
      },
      fieldNodesByField: {
        Product: {
          shippingEstimate: [weightField],
        },
      },
    } as unknown as StitchingInfo;

    expect(requiresDepsForField(stitchingInfo, subschema, 'Product', 'shippingEstimate')).toEqual(
      [],
    );
  });

  it('requiresDepsForField still returns deps when a resolvable @key exists', () => {
    const subschema = {
      name: 'inventory',
      merge: {
        Product: {
          fields: {
            shippingEstimate: {
              selectionSet: '{ weight }',
              computed: true,
            },
          },
        },
      },
    } as unknown as Subschema;

    const stitchingInfo = {
      mergedTypes: {
        Product: {
          selectionSets: new Map([[subschema, keySelection('id')]]),
          entryPointSelectionSets: new Map(),
        },
      },
      fieldNodesByField: {
        Product: {
          shippingEstimate: [weightField],
        },
      },
    } as unknown as StitchingInfo;

    expect(requiresDepsForField(stitchingInfo, subschema, 'Product', 'shippingEstimate')).toEqual([
      weightField,
    ]);
  });

  it('fieldFetchableOnSubschema is false for @requires without a resolvable @key', () => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        _: Boolean
      }
      type Product {
        id: ID!
        weight: Int
        shippingEstimate: Int
      }
    `);
    const subschema = {
      name: 'stub',
      schema,
      transformedSchema: schema,
      merge: {
        Product: {
          fields: {
            shippingEstimate: {
              selectionSet: '{ weight }',
              computed: true,
            },
          },
        },
      },
    } as unknown as Subschema;

    const stitchingInfo = {
      mergedTypes: {
        Product: {
          selectionSets: new Map(),
          entryPointSelectionSets: new Map(),
        },
      },
      fieldNodesByField: {
        Product: {
          shippingEstimate: [weightField],
        },
      },
    } as unknown as StitchingInfo;

    expect(fieldFetchableOnSubschema(stitchingInfo, subschema, 'Product', 'shippingEstimate')).toBe(
      false,
    );
  });
});
