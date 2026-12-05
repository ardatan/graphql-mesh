import {
  buildSchema,
  GraphQLObjectType,
  parse,
  type FieldNode,
  type SelectionSetNode,
} from 'graphql';
import { getVariableValues } from '@graphql-tools/delegate';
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
