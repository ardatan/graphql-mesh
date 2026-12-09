import { buildSchema, Kind, parse, type FieldNode, type SelectionSetNode } from 'graphql';
import {
  isPlannerStitchKeyField,
  markPlannerStitchKeyInject,
  readStitchedMergeKeyField,
  stampStitchKeyAliases,
  STITCH_KEY_VALUES,
} from '../src/backbone/stitchKeyAlias.js';

describe('stampStitchKeyAliases fragment type conditions', () => {
  const schema = buildSchema(/* GraphQL */ `
    type Product {
      upc: ID!
      tag: String
      price(currency: String!): Int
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

  function markInjectsInSelection(ss: SelectionSetNode): SelectionSetNode {
    return {
      ...ss,
      selections: ss.selections.map(sel => {
        if (sel.kind === Kind.FIELD && isPlannerStitchKeyField(sel.alias?.value, sel.name.value)) {
          return markPlannerStitchKeyInject({ ...sel });
        }
        if (sel.kind === Kind.INLINE_FRAGMENT) {
          return { ...sel, selectionSet: markInjectsInSelection(sel.selectionSet) };
        }
        return sel;
      }),
    };
  }

  it('does not stamp Product inject aliases onto Other runtime objects', () => {
    const ss = markInjectsInSelection(
      selectionSet(/* GraphQL */ `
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
      `),
    );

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

  it('stamps marked Product inject aliases for Product runtimes', () => {
    const ss = markInjectsInSelection(
      selectionSet(/* GraphQL */ `
        {
          item {
            ... on Product {
              __stitch_key_upc_0: upc
            }
          }
        }
      `),
    );

    const product = {
      __typename: 'Product',
      __stitch_key_upc_0: '1',
    };
    stampStitchKeyAliases(product, ss, undefined, schema);
    expect(readStitchedMergeKeyField(product, 'upc')).toBe('1');
  });

  it('does not stamp unmarked client __stitch_key_* aliases even when the field name matches', () => {
    const ss = selectionSet(/* GraphQL */ `
      {
        item {
          ... on Product {
            __stitch_key_price_0: price(currency: "EUR")
          }
        }
      }
    `);

    const product = {
      __typename: 'Product',
      price: 10,
      __stitch_key_price_0: 99,
    };
    stampStitchKeyAliases(product, ss, undefined, schema);
    // Client EUR alias must not overlay the required USD merge-key value.
    expect((product as any)[STITCH_KEY_VALUES]).toBeUndefined();
    expect(readStitchedMergeKeyField(product, 'price')).toBe(10);
  });

  it('stamps marked planner injects that carry field arguments', () => {
    const inject = markPlannerStitchKeyInject({
      kind: Kind.FIELD,
      alias: { kind: Kind.NAME, value: '__stitch_key_price_0' },
      name: { kind: Kind.NAME, value: 'price' },
      arguments: [
        {
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: 'currency' },
          value: { kind: Kind.STRING, value: 'USD' },
        },
      ],
    } satisfies FieldNode);

    const ss: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [inject],
    };
    const product = {
      __typename: 'Product',
      __stitch_key_price_0: 50,
    };
    stampStitchKeyAliases(product, ss, undefined, schema);
    expect(readStitchedMergeKeyField(product, 'price')).toBe(50);
  });
});
