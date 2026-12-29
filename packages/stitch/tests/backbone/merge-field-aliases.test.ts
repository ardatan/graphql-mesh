import {
  buildSchema,
  Kind,
  parse,
  print,
  validate,
  type FragmentDefinitionNode,
  type OperationDefinitionNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { parseSelectionSet } from '@graphql-tools/utils';
import {
  buildBatchedMergeDocument,
  restoreMergeFieldAliases,
} from '../../src/backbone/mergeEntry.js';
import { assignEntityLists } from '../../src/backbone/plan/optimize/entityLists.js';
import { getStitchingInfo } from '../../src/getStitchingInfo.js';
import { stitchSchemas } from '../../src/stitchSchemas.js';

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

  it('rewrites a shared fragment once for equal nested conflicts', () => {
    const schema = buildSchema(/* GraphQL */ `
      scalar _Any
      type User {
        value: Int
        next: User
      }
      type Other {
        value: Int!
        next: Other
      }
      union _Entity = User | Other
      type Query {
        _entities(representations: [_Any!]!): [_Entity]!
      }
    `);
    const depth = 14;
    const chain = (type: string) =>
      [
        ...Array.from(
          { length: depth },
          (_, i) =>
            `fragment ${type}${i} on ${type} { next @include(if: true) { ...${type}${i + 1} } next { ...${type}${i + 1} } }`,
        ),
        `fragment ${type}${depth} on ${type} { value }`,
      ].join('\n');
    const fragments: Record<string, FragmentDefinitionNode> = {};
    for (const def of parse(`${chain('User')}\n${chain('Other')}`).definitions) {
      if (def.kind === Kind.FRAGMENT_DEFINITION) {
        fragments[def.name.value] = def;
      }
    }
    const built = buildBatchedMergeDocument(
      schema,
      entry,
      [
        { entityTypeName: 'User', selectionSet: parseSelectionSet('{ ...User0 }') },
        { entityTypeName: 'Other', selectionSet: parseSelectionSet('{ ...Other0 }') },
      ],
      'Nested',
      null,
      fragments,
    );
    expect(built!.fieldAliasRestores?.[0]).toBeDefined();
    const copies = Object.values(fragments).filter(def => def.name.value.startsWith('_stitch'));
    expect(copies.length).toBe(2 * (depth + 1));
    const document = {
      ...built!.document,
      definitions: [...built!.document.definitions, ...copies],
    };
    expect(validate(schema, document)).toEqual([]);
  });

  it('merges the restores of branching shared fragments once', () => {
    const schema = buildSchema(/* GraphQL */ `
      scalar _Any
      type User {
        value: Int
        left: User
        right: User
      }
      type Other {
        value: Int!
        left: Other
        right: Other
      }
      union _Entity = User | Other
      type Query {
        _entities(representations: [_Any!]!): [_Entity]!
      }
    `);
    const depth = 20;
    const chain = (type: string) =>
      [
        ...Array.from(
          { length: depth },
          (_, i) =>
            `fragment ${type}${i} on ${type} { left { ...${type}${i + 1} } right { ...${type}${i + 1} } ...${type}${i + 1} }`,
        ),
        `fragment ${type}${depth} on ${type} { value }`,
      ].join('\n');
    const fragments: Record<string, FragmentDefinitionNode> = {};
    for (const def of parse(`${chain('User')}\n${chain('Other')}`).definitions) {
      if (def.kind === Kind.FRAGMENT_DEFINITION) {
        fragments[def.name.value] = def;
      }
    }
    const built = buildBatchedMergeDocument(
      schema,
      entry,
      [
        { entityTypeName: 'User', selectionSet: parseSelectionSet('{ ...User0 }') },
        { entityTypeName: 'Other', selectionSet: parseSelectionSet('{ ...Other0 }') },
      ],
      'Branching',
      null,
      fragments,
    );
    const restore = built!.fieldAliasRestores![0]!;
    expect(restore.renames).toEqual({ a0_value: 'value' });
    expect(restore.fields!.left).toBe(restore.fields!.right);
    const entity = { a0_value: 1, left: { a0_value: 2, right: { a0_value: 3 } } };
    restoreMergeFieldAliases(entity, restore);
    expect(entity).toEqual({ value: 1, left: { value: 2, right: { value: 3 } } });
  });

  it.each([false, true])('compares repeated nested shared fragments once: %s', conflict => {
    const schema = buildSchema(/* GraphQL */ `
      scalar _Any
      type User {
        value: Int
        next: User
      }
      type Other {
        value: Int!
      }
      union _Entity = User | Other
      type Query {
        _entities(representations: [_Any!]!): [_Entity]!
      }
    `);
    const chain = Array.from(
      { length: 30 },
      (_, i) =>
        `fragment F${i} on User { next @include(if: true) { ...F${i + 1} } next { ...F${i + 1} } }`,
    ).join('\n');
    const fragments: Record<string, FragmentDefinitionNode> = {};
    for (const def of parse(`${chain}\nfragment F30 on User { value }`).definitions) {
      if (def.kind === Kind.FRAGMENT_DEFINITION) {
        fragments[def.name.value] = def;
      }
    }
    const built = buildBatchedMergeDocument(
      schema,
      entry,
      [
        { entityTypeName: 'User', selectionSet: parseSelectionSet('{ value ...F0 }') },
        {
          entityTypeName: conflict ? 'Other' : 'User',
          selectionSet: parseSelectionSet('{ value }'),
        },
      ],
      'Nested',
      null,
      fragments,
    );
    expect(built!.fieldAliasRestores != null).toBe(conflict);
  });
});

it('splits entity lists for a shared fragment chain with many conditions', () => {
  const schema = buildSchema(/* GraphQL */ `
    type Query {
      users(ids: [ID!]!): [User]
    }
    type User {
      id: ID!
      weight: Int!
    }
  `);
  const stitched = stitchSchemas({
    subschemas: [
      {
        schema,
        merge: {
          User: {
            selectionSet: '{ id }',
            fieldName: 'users',
            key: ({ id }: { id: string }) => id,
            argsFromKeys: ids => ({ ids }),
            fields: { weight: { selectionSet: '{ id }', computed: true } },
          },
        },
      },
    ],
  });
  const stitchingInfo = getStitchingInfo(stitched);
  const subschema = [...stitchingInfo.mergedTypes['User']!.selectionSets.keys()][0] as Subschema;
  const chain = Array.from(
    { length: 30 },
    (_, i) => `fragment F${i} on User { ...F${i + 1} @include(if: $g${i}) ...F${i + 1} }`,
  ).join('\n');
  const fragments: Record<string, FragmentDefinitionNode> = {};
  for (const def of parse(`${chain}\nfragment F30 on User { weight }`).definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragments[def.name.value] = def;
    }
  }
  const listsOf = (...selections: string[]) =>
    assignEntityLists(
      schema,
      stitchingInfo,
      subschema,
      selections.map(selection => ({
        entityTypeName: 'User',
        selectionSet: parseSelectionSet(selection),
      })),
      new Set(),
      fragments,
    );
  expect(listsOf('{ ...F0 }', '{ ...F0 }')).toBeUndefined();
  expect(listsOf('{ ...F0 }', '{ ...F0 @include(if: $on) }')).toEqual([0, 1]);
  expect(listsOf('{ ...F0 }', '{ id }')).toEqual([0, 1]);
  for (const def of parse(
    'fragment F on User { ...G @include(if: $x) } fragment G on User { weight }',
  ).definitions) {
    if (def.kind === Kind.FRAGMENT_DEFINITION) {
      fragments[def.name.value] = def;
    }
  }
  expect(
    listsOf('{ ...F @include(if: $y) }', '{ ...F @include(if: $y) ...G @include(if: $x) }'),
  ).toEqual([0, 1]);
});
