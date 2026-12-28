import {
  graphql,
  parse,
  print,
  subscribe,
  validate,
  type ExecutionResult,
  type GraphQLSchema,
} from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionRequest } from '@graphql-tools/utils';
import { getBackboneExecutorBySchema } from '../src/backbone/index.js';
import { stitchSchemas } from '../src/stitchSchemas.js';

const people: Record<string, any> = {
  '1': {
    id: '1',
    name: 'Remote',
    surname: 'RemoteSurname',
    friend: { id: '2', name: 'FriendName', surname: 'FriendSurname' },
  },
};

function createRemoteSubschema(
  personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]),
) {
  return {
    schema: makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Person {
          id: ID!
          name: String
          surname: String
          friend: Person
        }
        type Query {
          personById(id: ID!): Person
        }
      `,
      resolvers: {
        Query: { personById },
      },
    }),
    merge: {
      Person: {
        fieldName: 'personById',
        args: (originalResult: any) => ({ id: originalResult.id }),
        selectionSet: '{ id }',
      },
    },
  };
}

describe('local fields returning merged types', () => {
  it('resolves a mix of local and remote fields from a key-only local result', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({ id: '1' }),
        },
        Person: {
          name: () => 'Joe',
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            name
            surname
          }
        }
      `,
    });
    // name comes from the local resolver, surname from the remote subschema
    expect(result).toEqual({
      data: { getPerson: { name: 'Joe', surname: 'RemoteSurname' } },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('does not delegate when the payload and local resolvers cover the request', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({ id: '1' }),
        },
        Person: {
          name: () => 'Joe',
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            id
            name
          }
        }
      `,
    });
    expect(result).toEqual({
      data: { getPerson: { id: '1', name: 'Joe' } },
    });
    expect(personById).not.toHaveBeenCalled();
  });

  it('resolves aliased fields from the payload without delegating', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({ id: '1', name: 'Local' }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            fullName: name
          }
        }
      `,
    });
    expect(result).toEqual({ data: { getPerson: { fullName: 'Local' } } });
    expect(personById).not.toHaveBeenCalled();
  });

  it('resolves aliased fields from local resolvers and delegates the rest', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({ id: '1' }),
        },
        Person: {
          name: () => 'Joe',
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            fullName: name
            familyName: surname
          }
        }
      `,
    });
    expect(result).toEqual({
      data: { getPerson: { fullName: 'Joe', familyName: 'RemoteSurname' } },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('resolves aliased payload fields to null once delegation happens', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({ id: '1', name: 'Local' }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            fullName: name
            familyName: surname
          }
        }
      `,
    });
    expect(result).toEqual({
      data: { getPerson: { fullName: 'Local', familyName: 'RemoteSurname' } },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('resolves aliases on nested payload objects to null once delegation happens', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({
            id: '1',
            friend: { id: '2', name: 'LocalFriend' },
          }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            friend {
              nick: name
              surname
            }
          }
        }
      `,
    });
    expect(result).toEqual({
      data: {
        getPerson: {
          friend: { nick: 'LocalFriend', surname: 'FriendSurname' },
        },
      },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('hydrates a typeDefs-defined field through the default resolver', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        type Query {
          personCreated: PersonCreated
        }
        type PersonCreated {
          person: Person
          cursor: String
        }
      `,
      resolvers: {
        Query: {
          personCreated: () => ({ person: { id: '1' }, cursor: 'c1' }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          personCreated {
            person {
              name
              surname
            }
            cursor
          }
        }
      `,
    });
    expect(result).toEqual({
      data: {
        personCreated: {
          person: { name: 'Remote', surname: 'RemoteSurname' },
          cursor: 'c1',
        },
      },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('does not delegate when the local result already satisfies the request', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({
            id: '1',
            name: 'Local',
            surname: 'LocalSurname',
          }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          getPerson {
            name
            surname
          }
        }
      `,
    });
    expect(result).toEqual({
      data: { getPerson: { name: 'Local', surname: 'LocalSurname' } },
    });
    expect(personById).not.toHaveBeenCalled();
  });

  it('treats a subscription payload as the field value when no resolve is given', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        type Subscription {
          personCreated: PersonCreated
        }
        type PersonCreated {
          person: Person
          cursor: String
        }
      `,
      resolvers: {
        Subscription: {
          personCreated: {
            async *subscribe() {
              yield { personCreated: { person: { id: '1' }, cursor: 'c1' } };
            },
          },
        },
      },
    });
    const sub = (await subscribe({
      schema: stitchedSchema,
      document: parse(/* GraphQL */ `
        subscription {
          personCreated {
            person {
              name
            }
            cursor
          }
        }
      `),
    })) as AsyncIterableIterator<ExecutionResult>;
    const first = await sub.next();
    expect(first.value).toEqual({
      data: {
        personCreated: { person: { name: 'Remote' }, cursor: 'c1' },
      },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('hydrates partial results of a user resolver overriding a subschema field', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      resolvers: {
        Query: {
          // takes over the proxied field, but only returns the key
          personById: (_root: unknown, { id }: { id: string }) => ({ id }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          personById(id: "1") {
            name
            surname
          }
        }
      `,
    });
    expect(result).toEqual({
      data: { personById: { name: 'Remote', surname: 'RemoteSurname' } },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });

  it('keeps the proxying resolver of subschema fields without local resolvers', async () => {
    const personById = jest.fn((_root: unknown, { id }: { id: string }) => people[id]);
    const stitchedSchema = stitchSchemas({
      subschemas: [createRemoteSubschema(personById)],
      typeDefs: /* GraphQL */ `
        extend type Query {
          getPerson: Person
        }
      `,
      resolvers: {
        Query: {
          getPerson: () => ({ id: '1' }),
        },
      },
    });
    const result = await graphql({
      schema: stitchedSchema,
      source: /* GraphQL */ `
        {
          personById(id: "1") {
            id
            name
          }
        }
      `,
    });
    expect(result).toEqual({
      data: { personById: { id: '1', name: 'Remote' } },
    });
    expect(personById).toHaveBeenCalledTimes(1);
  });
});

describe('objects with only gateway fields selected', () => {
  function createGateway({ merge = true }: { merge?: boolean } = {}) {
    const requests: string[] = [];
    const missingParts: unknown[] = [];
    const part = { __typename: 'Part', id: '1', name: 'Bolt', box: { size: 1 } };
    const parts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          part: Part
          missing: Part
          parts: [Part]
          grid: [[Part!]!]
          node: Node
          thing: Thing
          partById(id: ID!): Part
        }
        type Mutation {
          addPart: Part
        }
        interface Node {
          id: ID!
        }
        union Thing = Part | Box
        type Part implements Node {
          id: ID!
          name: String
          box: Box
          noBox: Box
        }
        type Box {
          size: Int
        }
      `,
      resolvers: {
        Query: {
          part: () => part,
          missing: () => null,
          parts: () => [part, null, part],
          grid: () => [[part], [part]],
          node: () => part,
          thing: () => part,
          partById: () => part,
        },
        Mutation: { addPart: () => part },
      },
    });
    const suppliers = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          partFromSuppliers(id: ID!): Part
        }
        type Part {
          id: ID!
          price: Int
          supplier: Supplier
          suppliers: [Supplier]
          noSupplier: Supplier
        }
        type Supplier {
          city: String
          contact: Contact
        }
        type Contact {
          phone: String
        }
      `,
      resolvers: {
        Query: {
          partFromSuppliers: (_root: unknown, { id }: { id: string }) => ({
            id,
            price: 5,
            supplier: { city: 'Izmir', contact: { phone: '1' } },
            suppliers: [{ city: 'Izmir' }, null],
            noSupplier: null,
          }),
        },
      },
    });
    const subschema = (name: string, schema: GraphQLSchema, fieldName: string) => ({
      schema,
      executor(request: ExecutionRequest) {
        expect(validate(schema, request.document)).toEqual([]);
        requests.push(`${name}: ${print(request.document).replace(/\s+/g, ' ').trim()}`);
        return createDefaultExecutor(schema)(request);
      },
      merge: merge
        ? {
            Part: { selectionSet: '{ id }', fieldName, args: ({ id }: any) => ({ id }) },
          }
        : undefined,
    });
    const schema = stitchSchemas({
      subschemas: [
        subschema('parts', parts, 'partById'),
        subschema('suppliers', suppliers, 'partFromSuppliers'),
      ],
      typeDefs: /* GraphQL */ `
        extend type Query {
          localPart: Part
        }
        extend interface Node {
          bare: String
        }
        extend type Part {
          bare: String
          echo(value: Int): String
          readsName: String
        }
        extend type Box {
          bare: String
        }
        extend type Supplier {
          bare: String
        }
        extend type Contact {
          bare: String
        }
      `,
      resolvers: {
        Query: { localPart: () => ({ id: '1' }) },
        Part: {
          bare: parent => {
            if (parent == null) {
              missingParts.push(parent);
            }
            return 'part';
          },
          echo: (_parent, { value }) => `echo ${value}`,
          readsName: ({ name }) => String(name),
        },
        Box: { bare: () => 'box' },
        Supplier: { bare: () => 'supplier' },
        Contact: { bare: () => 'contact' },
      },
    });
    return { schema, requests, missingParts };
  }

  const modes = {
    planner: (schema: GraphQLSchema, source: string) =>
      getBackboneExecutorBySchema(schema)({ document: parse(source) }) as Promise<ExecutionResult>,
    'root resolvers': (schema: GraphQLSchema, source: string) => graphql({ schema, source }),
  };

  type Case = [source: string, data: unknown, requests: string[]];

  const rootCases: Case[] = [
    ['{ part { bare } }', { part: { bare: 'part' } }, ['parts: { part { __typename } }']],
    [
      '{ p: part { x: bare one: echo(value: 1) two: echo(value: 2) } }',
      { p: { x: 'part', one: 'echo 1', two: 'echo 2' } },
      ['parts: { p: part { __typename } }'],
    ],
    [
      '{ part { __typename: bare } }',
      { part: { __typename: 'part' } },
      ['parts: { part { __stitch_typename: __typename } }'],
    ],
    ['{ missing { bare } }', { missing: null }, ['parts: { missing { __typename } }']],
    [
      '{ parts { bare } }',
      { parts: [{ bare: 'part' }, null, { bare: 'part' }] },
      ['parts: { parts { __typename } }'],
    ],
    [
      '{ grid { bare } }',
      { grid: [[{ bare: 'part' }], [{ bare: 'part' }]] },
      ['parts: { grid { __typename } }'],
    ],
    [
      '{ part { ...Bare } } fragment Bare on Part { ... on Node { bare } }',
      { part: { bare: 'part' } },
      ['parts: { part { __typename } }'],
    ],
    // A resolver without a `selectionSet` gets only what the client asked for.
    [
      '{ part { readsName } }',
      { part: { readsName: 'undefined' } },
      ['parts: { part { __typename } }'],
    ],
    [
      'mutation { addPart { bare } }',
      { addPart: { bare: 'part' } },
      ['parts: mutation { addPart { __typename } }'],
    ],
    [
      'query ($on: Boolean = true) { part { bare @include(if: $on) } }',
      { part: { bare: 'part' } },
      ['parts: { part { __typename } }'],
    ],
    [
      'query ($on: Boolean = true) { part { ... @skip(if: $on) { bare } } }',
      { part: {} },
      ['parts: { part { __typename } }'],
    ],
    ['{ part { bare @include(if: false) } }', { part: {} }, ['parts: { part { __typename } }']],
  ];

  const nestedCases: Case[] = [
    [
      '{ part { supplier { bare } } }',
      { part: { supplier: { bare: 'supplier' } } },
      ['supplier { __typename }'],
    ],
    [
      '{ part { price supplier { bare } } }',
      { part: { price: 5, supplier: { bare: 'supplier' } } },
      ['price supplier { __typename }'],
    ],
    [
      '{ part { supplier { __typename: bare } } }',
      { part: { supplier: { __typename: 'supplier' } } },
      ['supplier { __stitch_typename: __typename }'],
    ],
    [
      '{ part { supplier { ... on Supplier { bare } } } }',
      { part: { supplier: { bare: 'supplier' } } },
      ['supplier { __typename }'],
    ],
    [
      '{ part { suppliers { bare } } }',
      { part: { suppliers: [{ bare: 'supplier' }, null] } },
      ['suppliers { __typename }'],
    ],
    [
      '{ part { noSupplier { bare } } }',
      { part: { noSupplier: null } },
      ['noSupplier { __typename }'],
    ],
    [
      '{ part { supplier { bare contact { bare } } } }',
      { part: { supplier: { bare: 'supplier', contact: { bare: 'contact' } } } },
      ['supplier { contact { __typename } }'],
    ],
    [
      '{ part { supplier { ...S } } } fragment S on Supplier { contact { bare } }',
      { part: { supplier: { contact: { bare: 'contact' } } } },
      ['supplier { ... on Supplier { contact { __typename } } }'],
    ],
    // Another selection already loads the object, so nothing is added.
    [
      '{ part { supplier { city } ... on Part { supplier { bare } } } }',
      { part: { supplier: { city: 'Izmir', bare: 'supplier' } } },
      ['supplier { city }'],
    ],
    [
      '{ part { ... on Part { supplier { bare } } ... on Part { supplier { city } } } }',
      { part: { supplier: { bare: 'supplier', city: 'Izmir' } } },
      ['supplier { city }'],
    ],
    [
      '{ part { supplier { bare } supplier { city } } }',
      { part: { supplier: { bare: 'supplier', city: 'Izmir' } } },
      ['supplier { city }'],
    ],
    [
      '{ part { supplier { city bare } } }',
      { part: { supplier: { city: 'Izmir', bare: 'supplier' } } },
      ['supplier { city }'],
    ],
  ];

  describe.each(Object.entries(modes))('with the %s', (_mode, run) => {
    describe.each([true, false])('type merging: %s', merge => {
      it.each(rootCases)('%s', async (source, data, expectedRequests) => {
        const { schema, requests, missingParts } = createGateway({ merge });
        expect(await run(schema, source)).toEqual({ data });
        expect(requests).toEqual(expectedRequests);
        expect(missingParts).toEqual([]);
      });

      it.each([
        [
          '{ part { box { bare } noBox { bare } } }',
          { part: { box: { bare: 'box' }, noBox: null } },
        ],
        ['{ node { bare } }', { node: { bare: 'part' } }],
        ['{ thing { ... on Part { bare } } }', { thing: { bare: 'part' } }],
      ])('%s', async (source, data) => {
        const { schema, requests } = createGateway({ merge });
        expect(await run(schema, source)).toEqual({ data });
        expect(requests).toHaveLength(1);
      });
    });

    it.each(nestedCases)('%s from another subschema', async (source, data, [selection]) => {
      const { schema, requests } = createGateway();
      expect(await run(schema, source)).toEqual({ data });
      expect(requests).toHaveLength(2);
      expect(requests[1]).toContain(`{ partFromSuppliers(id: $id) { __typename ${selection} } }`);
    });

    it('adds nothing when the same object is loaded for another response key', async () => {
      const { schema, requests } = createGateway();
      expect(
        await run(schema, '{ part { supplier { city } } p: part { supplier { bare } } }'),
      ).toEqual({
        data: { part: { supplier: { city: 'Izmir' } }, p: { supplier: { bare: 'supplier' } } },
      });
      expect(requests).toHaveLength(2);
      expect(requests[1]).toContain('{ __typename supplier { city } }');
    });

    it('loads the object below a gateway field', async () => {
      const { schema, requests } = createGateway();
      expect(await run(schema, '{ localPart { supplier { bare } box { bare } } }')).toEqual({
        data: { localPart: { supplier: { bare: 'supplier' }, box: { bare: 'box' } } },
      });
      expect(requests.filter(request => request.includes('supplier {'))).toEqual([
        expect.stringContaining('{ __typename supplier { __typename } }'),
      ]);
      expect(requests.filter(request => request.includes('box {'))).toEqual([
        expect.stringContaining('{ __typename box { __typename } }'),
      ]);
    });

    it('still fails when no subschema can provide a selected field', async () => {
      const { schema, requests } = createGateway({ merge: false });
      const { errors } = await run(schema, '{ part { bare price } }');
      expect(errors?.[0]?.message).toContain('No subschema could satisfy root field part');
      expect(requests).toEqual([]);
    });
  });
});
