import { buildSchema, parse, print, type OperationDefinitionNode } from 'graphql';
import type { Subschema } from '@graphql-tools/delegate';
import type { PlanCtx } from '../../../../src/backbone/plan/resolveTo/deps';
import { entityFetchRequestSelection } from '../../../../src/backbone/preparePlanDocuments';

const selectionSetOf = (source: string) =>
  (parse(source).definitions[0] as OperationDefinitionNode).selectionSet;

it('keeps a provided field deep below a recursive interface', () => {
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
  const providesNick = () => ({
    providedSelectionsByField: new Map([
      [subschema, { next: selectionSetOf('{ owner { nick } }') }],
    ]),
  });
  // Doubling per level would run out of memory long before this depth.
  const depth = 30;
  const selection = `${'{ next '.repeat(depth)} { owner { nick } } ${'}'.repeat(depth)}`;
  const requested = entityFetchRequestSelection(subschema, selectionSetOf(selection), 'Toy', {
    schema,
    fragments: {},
    stitchingInfo: { mergedTypes: { Book: providesNick(), Toy: providesNick() } },
  } as unknown as PlanCtx);
  expect(print(requested)).toContain('nick');
});
