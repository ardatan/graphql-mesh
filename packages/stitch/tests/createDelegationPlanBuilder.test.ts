import { Kind, type FragmentDefinitionNode } from 'graphql';
import { Subschema } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { optimizeDelegationMap } from '../src/createDelegationPlanBuilder';

/**
 * Tests for fragment handling in delegation optimization.
 * These tests verify that the delegation plan builder correctly handles GraphQL fragments
 * when optimizing the delegation map across multiple subschemas.
 */
describe('fragment handling in delegation optimization', () => {
  /**
   * First test schema with a User.handle field unavailable on schema2, so
   * optimization cannot absorb every selection onto the second subschema.
   */
  const schema1 = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type User {
        id: ID!
        name: String!
        handle: String!
        profile: Profile!
      }
      type Profile {
        bio: String!
        location: String!
      }
      type Query {
        user(id: ID!): User
      }
    `,
  });

  /**
   * Second test schema with Profile.email (unavailable on schema1). A named
   * fragment that selects profile { email } must stay on this subschema once
   * the optimizer resolves the spread.
   */
  const schema2 = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type User {
        id: ID!
        name: String!
        profile: Profile!
      }
      type Profile {
        bio: String!
        location: String!
        email: String!
      }
      type Query {
        user(id: ID!): User
      }
    `,
  });

  const subschema1 = new Subschema({ schema: schema1 });
  const subschema2 = new Subschema({ schema: schema2 });

  /**
   * Tests that the delegation map optimization correctly handles fragments
   * by resolving spreads before deciding which subschema can absorb them.
   */
  it('should optimize delegation map considering fragments', () => {
    const fragments: Record<string, FragmentDefinitionNode> = {
      UserEmailProfile: {
        kind: Kind.FRAGMENT_DEFINITION,
        name: { kind: Kind.NAME, value: 'UserEmailProfile' },
        typeCondition: {
          kind: Kind.NAMED_TYPE,
          name: { kind: Kind.NAME, value: 'User' },
        },
        selectionSet: {
          kind: Kind.SELECTION_SET,
          selections: [
            {
              kind: Kind.FIELD,
              name: { kind: Kind.NAME, value: 'profile' },
              selectionSet: {
                kind: Kind.SELECTION_SET,
                selections: [
                  {
                    kind: Kind.FIELD,
                    name: { kind: Kind.NAME, value: 'email' },
                  },
                ],
              },
            },
          ],
        },
      },
    };

    const delegationMap = new Map();
    // Selection only available on schema1 — blocks absorbing schema1 into schema2.
    delegationMap.set(subschema1, {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.FIELD,
          name: { kind: Kind.NAME, value: 'handle' },
        },
      ],
    });
    // Fragment selects profile.email, only available on schema2.
    delegationMap.set(subschema2, {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.FRAGMENT_SPREAD,
          name: { kind: Kind.NAME, value: 'UserEmailProfile' },
        },
      ],
    });

    optimizeDelegationMap(delegationMap, 'User', fragments);

    // Fragment-aware optimization keeps both entries: handle cannot move to
    // schema2, and resolving the spread keeps email on schema2.
    expect(delegationMap.size).toBe(2);
    expect(delegationMap.has(subschema1)).toBe(true);
    expect(delegationMap.has(subschema2)).toBe(true);
    expect(delegationMap.get(subschema1)!.selections).toEqual([
      {
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: 'handle' },
      },
    ]);
    expect(delegationMap.get(subschema2)!.selections).toEqual([
      {
        kind: Kind.FRAGMENT_SPREAD,
        name: { kind: Kind.NAME, value: 'UserEmailProfile' },
      },
    ]);
  });

  it('moves a fragment spread selecting shared fields onto the absorbing subschema', () => {
    const fragments: Record<string, FragmentDefinitionNode> = {
      UserBioProfile: {
        kind: Kind.FRAGMENT_DEFINITION,
        name: { kind: Kind.NAME, value: 'UserBioProfile' },
        typeCondition: {
          kind: Kind.NAMED_TYPE,
          name: { kind: Kind.NAME, value: 'User' },
        },
        selectionSet: {
          kind: Kind.SELECTION_SET,
          selections: [
            {
              kind: Kind.FIELD,
              name: { kind: Kind.NAME, value: 'profile' },
              selectionSet: {
                kind: Kind.SELECTION_SET,
                selections: [
                  {
                    kind: Kind.FIELD,
                    name: { kind: Kind.NAME, value: 'bio' },
                  },
                ],
              },
            },
          ],
        },
      },
    };

    const delegationMap = new Map();
    delegationMap.set(subschema1, {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.FIELD,
          name: { kind: Kind.NAME, value: 'handle' },
        },
        {
          kind: Kind.FRAGMENT_SPREAD,
          name: { kind: Kind.NAME, value: 'UserBioProfile' },
        },
      ],
    });
    delegationMap.set(subschema2, {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.FIELD,
          name: { kind: Kind.NAME, value: 'name' },
        },
      ],
    });

    optimizeDelegationMap(delegationMap, 'User', fragments);

    // bio is available on both; optimizer may absorb schema2 into schema1 or
    // keep both — schema1 must retain handle and receive the bio spread.
    expect(delegationMap.has(subschema1)).toBe(true);
    const s1 = delegationMap.get(subschema1)!.selections;
    expect(s1.some((s: any) => s.kind === Kind.FIELD && s.name.value === 'handle')).toBe(true);
    expect(
      s1.some((s: any) => s.kind === Kind.FRAGMENT_SPREAD && s.name.value === 'UserBioProfile'),
    ).toBe(true);
  });
});
