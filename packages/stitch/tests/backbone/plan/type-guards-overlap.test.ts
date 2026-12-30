import {
  buildSchema,
  GraphQLObjectType,
  parse,
  print,
  validate,
  type FieldNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { getVariableValues } from '@graphql-tools/delegate';
import {
  completeSelections,
  uncoveredSelections,
} from '../../../src/backbone/plan/selection/uncoveredSelections';
import {
  fieldSelectionCovers,
  selectionSetCovers,
} from '../../../src/backbone/plan/selectionCovers';
import {
  ancestorTypeGuardsCanOverlap,
  ancestorTypeGuardsImpliedBy,
} from '../../../src/backbone/plan/typeGuards';

describe('ancestor type guard overlap and selection coverage', () => {
  const schema = buildSchema(/* GraphQL */ `
    interface A {
      id: ID!
    }
    interface B {
      id: ID!
    }
    interface ExclusiveX {
      id: ID!
    }
    interface ExclusiveY {
      id: ID!
    }
    type Overlap implements A & B {
      id: ID!
    }
    type OnlyX implements ExclusiveX {
      id: ID!
    }
    type OnlyY implements ExclusiveY {
      id: ID!
    }
    type Query {
      _empty: String
    }
  `);

  it('detects implication, partial overlap, and exclusive ancestor guards', () => {
    const overlapA = [{ depth: 0, types: ['A'] }];
    const overlapB = [{ depth: 0, types: ['B'] }];
    const exclusiveX = [{ depth: 0, types: ['ExclusiveX'] }];
    const exclusiveY = [{ depth: 0, types: ['ExclusiveY'] }];
    const narrower = [{ depth: 0, types: ['Overlap'] }];

    expect(ancestorTypeGuardsImpliedBy(schema, narrower, overlapA)).toBe(true);
    expect(ancestorTypeGuardsImpliedBy(schema, overlapA, overlapB)).toBe(false);
    expect(ancestorTypeGuardsImpliedBy(schema, overlapB, overlapA)).toBe(false);
    expect(ancestorTypeGuardsCanOverlap(schema, overlapA, overlapB)).toBe(true);
    expect(ancestorTypeGuardsCanOverlap(schema, exclusiveX, exclusiveY)).toBe(false);
    expect(ancestorTypeGuardsImpliedBy(schema, exclusiveX, exclusiveY)).toBe(false);
  });

  it('requires concrete selection coverage before abstract suppression is safe', () => {
    const abstractField = (parse('{ author { id } }').definitions[0] as any).selectionSet
      .selections[0] as FieldNode;
    const concretePartial = (parse('{ author { name } }').definitions[0] as any).selectionSet
      .selections[0] as FieldNode;
    const concreteFull = (parse('{ author { id name } }').definitions[0] as any).selectionSet
      .selections[0] as FieldNode;

    expect(fieldSelectionCovers(concretePartial, abstractField)).toBe(false);
    expect(fieldSelectionCovers(concreteFull, abstractField)).toBe(true);
    expect(
      selectionSetCovers(
        concreteFull.selectionSet as SelectionSetNode,
        abstractField.selectionSet as SelectionSetNode,
      ),
    ).toBe(true);
  });

  it('does not count skipped source fields or unproven typed fragments as coverage', () => {
    const needed = (parse('{ author { id } }').definitions[0] as any).selectionSet
      .selections[0] as FieldNode;
    const skippedId = (
      parse('query ($withId: Boolean!) { author { name id @include(if: $withId) } }')
        .definitions[0] as any
    ).selectionSet.selections[0] as FieldNode;
    const typedFragmentOnly = (
      parse('{ author { name ... on Person { id } } }').definitions[0] as any
    ).selectionSet.selections[0] as FieldNode;

    expect(fieldSelectionCovers(skippedId, needed, getVariableValues({ withId: false }))).toBe(
      false,
    );
    expect(fieldSelectionCovers(skippedId, needed, getVariableValues({ withId: true }))).toBe(true);
    expect(fieldSelectionCovers(typedFragmentOnly, needed)).toBe(false);
  });

  it('does not treat differently argued fields as covering each other', () => {
    const needed = (parse('{ author { friends(first: 10) { id } } }').definitions[0] as any)
      .selectionSet.selections[0] as FieldNode;
    const partial = (parse('{ author { friends(first: 1) { id } } }').definitions[0] as any)
      .selectionSet.selections[0] as FieldNode;
    const full = (parse('{ author { friends(first: 10) { id } } }').definitions[0] as any)
      .selectionSet.selections[0] as FieldNode;

    expect(fieldSelectionCovers(partial, needed)).toBe(false);
    expect(fieldSelectionCovers(full, needed)).toBe(true);
  });

  it('treats Overlap as a concrete subtype of both A and B', () => {
    const overlap = schema.getType('Overlap');
    expect(overlap).toBeInstanceOf(GraphQLObjectType);
    expect(schema.isSubType(schema.getType('A') as any, overlap as any)).toBe(true);
    expect(schema.isSubType(schema.getType('B') as any, overlap as any)).toBe(true);
  });
});

describe('coverage of selections that are planned in more than one step', () => {
  const schema = buildSchema(/* GraphQL */ `
    interface Named {
      name: String
      part: Part
      nick: String
    }
    interface Priced {
      name: String
      part: Part
    }
    type Book implements Named {
      name: String
      part: Part
      nick: String
    }
    type Kit implements Named & Priced {
      name: String
      part: Part
      nick: String
    }
    type Toy implements Priced {
      name: String
      part: Part
    }
    type Part {
      id(at: Int): ID
      size: Int
      part: Part
    }
    union Item = Book | Kit | Toy
    type Query {
      item: Item
    }
  `);
  const ctx = { schema, fragments: {} };
  const selectionsOf = (selection: string): readonly SelectionNode[] =>
    (parse(`{ ${selection} }`, { noLocation: true }).definitions[0] as any).selectionSet.selections;
  const printed = (selections: readonly SelectionNode[]) =>
    selections.map(s => print(s).replace(/\s+/g, ' ')).join(' ');

  it.each([
    // Only a kit is both `Named` and `Priced`.
    ['... on Priced { name }', '... on Priced { name }'],
    ['... on Named { name }', '... on Named { name }'],
    ['... on Toy { name }', '... on Toy { name }'],
    ['... on Priced { part { size } }', '... on Priced { part { size } }'],
    ['... on Kit { name }', ''],
    ['... on Priced { ... on Named { name part { size } } }', ''],
  ])('checks every type condition around a planned field: %s', (wanted, uncovered) => {
    const planned = selectionsOf('... on Named { ... on Priced { name part { size } } }');
    expect(printed(uncoveredSelections(selectionsOf(wanted), planned, 'Item', ctx))).toBe(
      uncovered,
    );
  });

  it('keeps a fragment that the fields inside it need to be valid', () => {
    const wanted = '... on Named { ... on Priced { ... on Named { nick } name } }';
    const uncovered = printed(
      uncoveredSelections(selectionsOf(wanted), selectionsOf('__typename'), 'Item', ctx),
    );
    expect(uncovered).toBe(
      '... on Named { ... on Priced { ... on Named { nick } } } ... on Named { ... on Priced { name } }',
    );
    expect(validate(schema, parse(`{ item { ${uncovered} } }`))).toEqual([]);
  });

  it.each([
    ['... on Named { part { size } }', '... on Named { part { size id } }'],
    [
      '... on Named { ... on Priced { part { size } } }',
      '... on Named { ... on Priced { part { size id } } }',
    ],
    ['... on Priced { part { size } }', '... on Priced { part { size } }'],
    ['... on Kit { part { size } }', '... on Kit { part { size id } }'],
  ])('completes a field inside type conditions: %s', (planned, completed) => {
    const wanted = selectionsOf('... on Named { part { id size } }');
    expect(printed(completeSelections(selectionsOf(planned), wanted, 'Item', ctx))).toBe(completed);
  });

  it('keeps the narrower type of the fields it adds to a field that returns a broader type', () => {
    const narrow = buildSchema(/* GraphQL */ `
      interface Named {
        part: SpecialPart
      }
      interface Priced {
        part: Part
      }
      type Kit implements Named & Priced {
        part: SpecialPart
      }
      interface Part {
        size: Int
      }
      type SpecialPart implements Part {
        id: ID
        size: Int
      }
      type Query {
        kit: Kit
      }
    `);
    const complete = (planned: string, wanted: string) =>
      printed(
        completeSelections(selectionsOf(planned), selectionsOf(wanted), 'Kit', {
          schema: narrow,
          fragments: {},
        }),
      );
    const completed = complete(
      '... on Named { ... on Priced { part { size } } }',
      '... on Named { part { id size } }',
    );
    expect(completed).toBe(
      '... on Named { ... on Priced { part { size ... on SpecialPart { id } } } }',
    );
    expect(validate(narrow, parse(`{ kit { ${completed} } }`))).toEqual([]);
    expect(complete('part { id }', '... on Priced { part { id size } }')).toBe('part { id size }');
  });

  it('does not add what only some of the objects select', () => {
    const wanted = selectionsOf('... on Named { ... on Priced { part { id size } } }');
    const complete = (planned: string, typeName: string) =>
      printed(completeSelections(selectionsOf(planned), wanted, typeName, ctx));
    expect(complete('part { size }', 'Toy')).toBe('part { size }');
    expect(complete('part { size }', 'Kit')).toBe('part { size id }');
  });

  it('compares each field only with fields that have the same key', () => {
    const count = 200;
    const fields = (selection: string) =>
      Array.from({ length: count }, (_, i) => `a${i}: ${selection.replace('$i', `${i}`)}`).join(
        ' ',
      );
    // Each key that is built for a field reads its arguments a fixed number of times.
    let reads = 0;
    const counted = (selections: readonly SelectionNode[]) =>
      selections.map(selection => {
        const { arguments: args } = selection as FieldNode;
        return Object.defineProperty({ ...selection }, 'arguments', {
          enumerable: true,
          get: () => {
            reads++;
            return args;
          },
        });
      });
    const leaves = selectionsOf(fields('id(at: $i)'));
    expect(uncoveredSelections(counted(leaves), counted(leaves), 'Part', ctx)).toEqual([]);
    const parts = selectionsOf(fields('part { size }'));
    completeSelections(counted(parts), counted(parts), 'Part', ctx);
    expect(reads).toBeLessThan(count * 20);
  });
});
