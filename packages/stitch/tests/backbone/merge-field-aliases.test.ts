import {
  buildSchema,
  Kind,
  parse,
  print,
  validate,
  type FragmentDefinitionNode,
  type OperationDefinitionNode,
} from 'graphql';
import { parseSelectionSet } from '@graphql-tools/utils';
import {
  buildBatchedMergeDocument,
  restoreMergeFieldAliases,
} from '../../src/backbone/mergeEntry.js';

const conflictSchema = buildSchema(/* GraphQL */ `
  scalar _Any
  type CartItem {
    shippingWeightGrams: Int!
  }
  type Variant {
    shippingWeightGrams: Int
    shippingClass: String
  }
  union _Entity = CartItem | Variant
  type Query {
    _entities(representations: [_Any!]!): [_Entity]!
  }
`);

const compatibleSchema = buildSchema(/* GraphQL */ `
  scalar _Any
  type User {
    reviews: [String]
  }
  type Product {
    reviews: [String]
  }
  union _Entity = User | Product
  type Query {
    _entities(representations: [_Any!]!): [_Entity]!
  }
`);

const entry = {
  fieldName: '_entities',
  key: (parent: { id: string }) => parent.id,
  argsFromKeys: (keys: readonly unknown[]) => ({ representations: keys }),
};

describe('BatchFetch field aliases for conflicting selections', () => {
  it('aliases conflicting fields inside one _entities selection', () => {
    const built = buildBatchedMergeDocument(
      conflictSchema,
      entry,
      [
        {
          alias: '_e0',
          entityTypeName: 'CartItem',
          selectionSet: parseSelectionSet('{ shippingWeightGrams }'),
        },
        {
          alias: '_e1',
          entityTypeName: 'Variant',
          selectionSet: parseSelectionSet('{ shippingWeightGrams shippingClass }'),
        },
      ],
      'Checkout1',
    );
    expect(built).not.toBeNull();
    const printed = print(built!.document);
    expect(printed).toContain('_entities(representations: $representations)');
    expect(printed).not.toContain('_e0: _entities');
    expect(printed).not.toContain('_e1: _entities');
    expect(printed).toContain('a0_shippingWeightGrams: shippingWeightGrams');
    expect(printed).toContain('a1_shippingWeightGrams: shippingWeightGrams');
    expect(printed).toContain('shippingClass');
    expect(built!.fieldAliasRestores?.[0]?.renames).toEqual({
      a0_shippingWeightGrams: 'shippingWeightGrams',
    });
    expect(built!.fieldAliasRestores?.[1]?.renames).toEqual({
      a1_shippingWeightGrams: 'shippingWeightGrams',
    });
  });

  it('leaves a compatible overlapping selection unaliased', () => {
    const built = buildBatchedMergeDocument(compatibleSchema, entry, [
      {
        entityTypeName: 'User',
        selectionSet: parseSelectionSet('{ reviews }'),
      },
      {
        entityTypeName: 'Product',
        selectionSet: parseSelectionSet('{ reviews }'),
      },
    ]);
    const printed = print(built!.document);
    expect(printed).toContain('... on User');
    expect(printed).toContain('... on Product');
    expect(printed).toContain('reviews');
    expect(printed).not.toContain(': reviews');
    expect(built!.fieldAliasRestores).toBeUndefined();
  });

  it('renames aliased entity fields back to the client response keys', () => {
    const entity = { a0_shippingWeightGrams: 7, __typename: 'CartItem' };
    restoreMergeFieldAliases(entity, {
      renames: { a0_shippingWeightGrams: 'shippingWeightGrams' },
    });
    expect(entity).toEqual({ shippingWeightGrams: 7, __typename: 'CartItem' });
  });

  it('keeps a single merge variable on the rewritten document', () => {
    const operation = parse(/* GraphQL */ `
      query Checkout1 {
        cart {
          id
        }
      }
    `).definitions[0] as OperationDefinitionNode;
    const built = buildBatchedMergeDocument(
      conflictSchema,
      entry,
      [
        {
          entityTypeName: 'CartItem',
          selectionSet: parseSelectionSet('{ shippingWeightGrams }'),
        },
        {
          entityTypeName: 'Variant',
          selectionSet: parseSelectionSet('{ shippingWeightGrams }'),
        },
      ],
      operation.name,
      operation,
    );
    const op = built!.document.definitions[0] as OperationDefinitionNode;
    expect(op.variableDefinitions?.map(def => def.variable.name.value)).toEqual([
      'representations',
    ]);
  });

  it('aliases conflicting fields inside shared fragments once for each fragment', () => {
    const fragments: Record<string, FragmentDefinitionNode> = {};
    const chain = Array.from(
      { length: 20 },
      (_, i) => `fragment F${i} on CartItem { ...F${i + 1} ...F${i + 1} }`,
    ).join('\n');
    for (const def of parse(`${chain}\nfragment F20 on CartItem { shippingWeightGrams }`)
      .definitions) {
      if (def.kind === Kind.FRAGMENT_DEFINITION) {
        fragments[def.name.value] = def;
      }
    }
    const built = buildBatchedMergeDocument(
      conflictSchema,
      entry,
      [
        { entityTypeName: 'CartItem', selectionSet: parseSelectionSet('{ ...F0 }') },
        { entityTypeName: 'Variant', selectionSet: parseSelectionSet('{ shippingWeightGrams }') },
      ],
      'Checkout1',
      null,
      fragments,
    );
    expect(built!.fieldAliasRestores?.[0]?.renames).toEqual({
      a0_shippingWeightGrams: 'shippingWeightGrams',
    });
    const copies = Object.values(fragments).filter(def => def.name.value.startsWith('_stitch'));
    expect(copies).toHaveLength(21);
    const document = {
      ...built!.document,
      definitions: [...built!.document.definitions, ...copies],
    };
    expect(validate(conflictSchema, document)).toEqual([]);
  });
});
