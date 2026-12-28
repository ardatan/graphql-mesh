import { buildSchema, parse, print, type OperationDefinitionNode } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { fieldNamesFromProvidesSelectionSet } from '../../../../src/backbone/plan/provides';
import { getNestedProvidesSelectionSet } from '../../../../src/backbone/plan/providesAndAvailability';
import type { PlanCtx } from '../../../../src/backbone/plan/resolveTo/deps';
import { entityFetchRequestSelection } from '../../../../src/backbone/preparePlanDocuments';

const selectionSetOf = (source: string) =>
  (parse(source).definitions[0] as OperationDefinitionNode).selectionSet;

const depth = 30;
const nested = (leaves: string) => `${'{ next '.repeat(depth)} ${leaves} ${'}'.repeat(depth)}`;

// Doubling per level would run out of memory long before this depth.
it.each([
  {
    case: 'every type provides the same',
    provides: { Book: '{ owner { nick } }', Toy: '{ owner { nick } }' },
    requested: ['nick'],
  },
  {
    case: 'every type also provides something else',
    provides: {
      Book: nested('{ owner { nick name } }'),
      Toy: nested('{ owner { nick email } }'),
    },
    requested: ['nick'],
  },
])(
  'filters provided fields deep below a recursive interface when $case',
  ({ provides, requested }) => {
    const schema = buildSchema(/* GraphQL */ `
      type Query {
        item: Item
      }
      interface Item {
        next: Item
        owner: User
      }
      type Book implements Item {
        next: Item
        owner: User
      }
      type Toy implements Item {
        next: Item
        owner: User
      }
      type User {
        id: ID!
      }
    `);
    const subschema = { schema } as Subschema;
    const mergedType = (next: string) => ({
      providedSelectionsByField: new Map([[subschema, { next: selectionSetOf(next) }]]),
    });
    // The first `next` is on `Toy` only. What both types provide starts at the second one.
    const document = print(
      entityFetchRequestSelection(
        subschema,
        selectionSetOf(`{ next { next ${nested('{ owner { nick name email } }')} } }`),
        'Toy',
        {
          schema,
          fragments: {},
          stitchingInfo: {
            mergedTypes: { Book: mergedType(provides.Book), Toy: mergedType(provides.Toy) },
          },
        } as unknown as PlanCtx,
      ),
    );
    expect(document.match(/\b(nick|name|email)\b/g)).toEqual(requested);
  },
);

it('reads the provided fields of a type once', () => {
  const schema = buildSchema(/* GraphQL */ `
    type Query {
      item: Item
    }
    type Item {
      owner: User
    }
    type User {
      id: ID!
    }
  `);
  const subschema = { schema } as Subschema;
  const names = Array.from({ length: 100 }, (_, i) => `field${i}`);
  const provided = selectionSetOf(`{ ${names.join(' ')} }`);
  let reads = 0;
  const counted = {
    ...provided,
    get selections() {
      reads++;
      return provided.selections;
    },
  };
  const parents = names.map((_, i) => `owner${i}: owner { ${names.join(' ')} }`);
  const requested = entityFetchRequestSelection(
    subschema,
    selectionSetOf(`{ ${parents.join(' ')} }`),
    'Item',
    {
      schema,
      fragments: {},
      stitchingInfo: {
        mergedTypes: {
          Item: { providedSelectionsByField: new Map([[subschema, { owner: counted }]]) },
        },
      },
    } as unknown as PlanCtx,
  );
  expect(print(requested).match(/\bfield\d+/g)).toHaveLength(names.length ** 2);
  expect(reads).toBeLessThan(10);
});

const itemTypes = /* GraphQL */ `
  interface Item {
    id: ID!
    owner: User
  }
  type Book implements Item {
    id: ID!
    owner: User
  }
  type Toy implements Item {
    id: ID!
    owner: User
  }
`;

it.each([
  ['Book', '... on Book { ... on Item { owner { nick } } }', true],
  ['Toy', '... on Book { ... on Item { owner { nick } } }', false],
  ['Toy', '... on Item { ... on Book { owner { nick } } }', false],
  ['Item', '... on Book { ... on Toy { owner { nick } } }', false],
  ['Item', '... { ... on Toy { owner { nick } } }', true],
  [undefined, '... on Book { ... { owner { nick } } }', false],
])('%s gets the fields below %s: %s', (forTypeName, provides, covered) => {
  const schema = buildSchema(`
    type Query {
      item: Item
    }
    type User {
      id: ID!
    }
    ${itemTypes}
  `);
  const providedSelectionSet = selectionSetOf(`{ ${provides} }`);
  expect(
    fieldNamesFromProvidesSelectionSet(providedSelectionSet, forTypeName, schema).has('owner'),
  ).toBe(covered);
  const below = getNestedProvidesSelectionSet(
    { providedSelectionSet },
    'owner',
    forTypeName,
    schema,
  );
  expect(below != null).toBe(covered);
});
