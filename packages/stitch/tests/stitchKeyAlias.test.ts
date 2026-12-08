import { buildSchema, parse, type SelectionSetNode } from 'graphql';
import {
  readStitchedMergeKeyField,
  stampStitchKeyAliases,
  STITCH_KEY_VALUES,
} from '../src/backbone/stitchKeyAlias.js';

describe('stampStitchKeyAliases fragment type conditions', () => {
  const schema = buildSchema(/* GraphQL */ `
    type Product {
      upc: ID!
      tag: String
    }
    type Other {
      upc: ID!
      tag: String
    }
    union Item = Product | Other
    type Query {
      item: Item
    }
  `);

  function selectionSet(source: string): SelectionSetNode {
    const doc = parse(`query ${source}`);
    const op = doc.definitions[0];
    if (op.kind !== 'OperationDefinition' || op.selectionSet == null) {
      throw new Error('expected operation selection set');
    }
    // `query { item { ... } }` → item field selectionSet
    const item = op.selectionSet.selections[0];
    if (item.kind !== 'Field' || item.selectionSet == null) {
      throw new Error('expected item field');
    }
    return item.selectionSet;
  }

  it('does not stamp Product inject aliases onto Other runtime objects', () => {
    const ss = selectionSet(/* GraphQL */ `
      {
        item {
          ... on Product {
            __stitch_key_upc_0: upc
          }
          ... on Other {
            upc
            __stitch_key_upc_0: tag
          }
        }
      }
    `);

    const other = {
      __typename: 'Other',
      upc: '2',
      __stitch_key_upc_0: 'label-2',
    };

    stampStitchKeyAliases(other, ss, undefined, schema);

    // Product fragment must not apply: client alias value must not become upc.
    expect((other as any)[STITCH_KEY_VALUES]).toBeUndefined();
    expect(readStitchedMergeKeyField(other, 'upc')).toBe('2');
  });

  it('stamps Product inject aliases for Product and interface-matching runtimes', () => {
    const ss = selectionSet(/* GraphQL */ `
      {
        item {
          ... on Product {
            __stitch_key_upc_0: upc
          }
        }
      }
    `);

    const product = {
      __typename: 'Product',
      __stitch_key_upc_0: '1',
    };
    stampStitchKeyAliases(product, ss, undefined, schema);
    expect(readStitchedMergeKeyField(product, 'upc')).toBe('1');
  });
});
