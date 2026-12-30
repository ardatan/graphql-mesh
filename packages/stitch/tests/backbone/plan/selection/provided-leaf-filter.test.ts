import {
  buildSchema,
  parse,
  print,
  type FieldNode,
  type FragmentDefinitionNode,
  type FragmentSpreadNode,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import { partitionSelectionsForSubschema } from '../../../../src/backbone/plan/abstract/partition';
import { ownedFragmentSpread } from '../../../../src/backbone/plan/ownedFragments';
import { fieldNamesFromProvidesSelectionSet } from '../../../../src/backbone/plan/provides';
import { getNestedProvidesSelectionSet } from '../../../../src/backbone/plan/providesAndAvailability';
import type { PlanCtx } from '../../../../src/backbone/plan/resolveTo/deps';
import { collectNestedKeys } from '../../../../src/backbone/plan/sharedResults/writers';
import { entityFetchRequestSelection } from '../../../../src/backbone/preparePlanDocuments';
import { getStitchingInfo } from '../../../../src/getStitchingInfo';
import { stitchSchemas } from '../../../../src/stitchSchemas';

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

describe('partitioning provided fields below a recursive interface', () => {
  const sdl = (title: string) => /* GraphQL */ `
    type Query {
      item: Item
    }
    interface Item {
      id: ID!
      next: Item
      ${title}
    }
    type Book implements Item {
      id: ID!
      next: Item
      ${title}
    }
    type Toy implements Item {
      id: ID!
      next: Item
      ${title}
    }
  `;
  const schema = stitchSchemas({
    subschemas: [
      { schema: buildSchema(sdl('')), name: 'social' },
      { schema: buildSchema(sdl('title: String')), name: 'catalog' },
    ],
  });
  const stitchingInfo = getStitchingInfo(schema)!;
  const social = [...stitchingInfo.subschemaMap.values()].find(s => s.name === 'social')!;

  /** How often the deepest level of the query is read while it is partitioned. */
  const readsOfDeepestLevel = (levels: number, level: (below: string) => string) => {
    let provides = '... on Book { title }';
    for (let i = 0; i < levels; i++) {
      provides = level(provides);
    }
    let reads = 0;
    const deepest = selectionSetOf('{ title }');
    let query: SelectionSetNode = {
      ...deepest,
      get selections() {
        reads++;
        return deepest.selections;
      },
    };
    for (let i = 0; i < levels; i++) {
      const [title, next] = selectionSetOf('{ title next { id } }').selections as FieldNode[];
      query = { ...deepest, selections: [title!, { ...next!, selectionSet: query }] };
    }
    const { available } = partitionSelectionsForSubschema(
      social,
      'Item',
      query,
      {
        schema,
        stitchingInfo,
        fragments: {},
        planVars: {},
        incompleteReasons: new Set(),
      } as unknown as PlanCtx,
      undefined,
      {
        parentTypeName: 'Query',
        parentFieldName: 'item',
        providedSelectionSet: selectionSetOf(`{ ${provides} }`),
      },
    );
    expect(print({ ...deepest, selections: available }).match(/\bnext\b/g)).toHaveLength(levels);
    return reads;
  };

  it('reads each level of the query as often at any depth', () => {
    const level = (below: string) =>
      `... on Book { title next { ${below} } } ... on Toy { next { id ${below} } }`;
    const shallow = readsOfDeepestLevel(2, level);
    const deep = readsOfDeepestLevel(8, level);
    expect(shallow).toBeGreaterThan(0);
    expect(deep).toBeLessThanOrEqual(shallow);
  });
});

describe('shared fragments', () => {
  const fragmentsOf = (source: string) =>
    Object.fromEntries(
      parse(source).definitions.map(def => {
        const fragment = def as FragmentDefinitionNode;
        return [fragment.name.value, fragment];
      }),
    );

  it('filters a fragment again for another @provides selection', () => {
    const planCtx = {
      schema: buildSchema('type Query { id: ID }'),
      fragments: fragmentsOf('fragment F on Query { id }'),
    } as unknown as PlanCtx;
    const subschema = {} as Subschema;
    const spread = selectionSetOf('{ ...F }').selections[0] as FragmentSpreadNode;
    const nameFor = (provides: string) => {
      const provided = selectionSetOf(provides);
      return ownedFragmentSpread(
        spread,
        subschema,
        'Query',
        planCtx,
        ['Query'],
        provided,
        () => provided,
      )!.name.value;
    };
    const nick = nameFor('{ nick }');
    const age = nameFor('{ age }');
    expect(age).not.toBe(nick);
    expect(nameFor('{ nick }')).toBe(nick);
    expect(print(planCtx.fragments[age]!.selectionSet)).toContain('age');
  });

  it('reads each fragment once to find nested fields', () => {
    const chain = Array.from(
      { length: 40 },
      (_, i) => `fragment F${i} on Query { ...F${i + 1} ...F${i + 1} }`,
    ).join('\n');
    const fragments = fragmentsOf(`${chain}\nfragment F40 on Query { next { id } }`);
    const keys = collectNestedKeys(selectionSetOf('{ ...F0 }'), fragments, new Set());
    expect([...keys]).toEqual(['next']);
  });
});
