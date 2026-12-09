import { createServer } from 'http';
import { parse } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { Opts } from '@e2e/opts';

/**
 * Same-subgraph @context / @fromContext cases: nearest ancestor wins, intermediate
 * wrappers, and type-conditioned context selections.
 */
const port = Opts(process.argv).getServicePort('shop');

createServer(
  createYoga({
    schema: buildSubgraphSchema([
      {
        typeDefs: parse(/* GraphQL */ `
          extend schema
            @link(
              url: "https://specs.apollo.dev/federation/v2.8"
              import: ["@key", "@context", "@fromContext"]
            )

          type Query {
            department: Department
            shelf: Shelf
            a: A
            b: B
            c: C
          }

          type Department @key(fields: "id") @context(name: "deptContext") {
            id: ID!
            region: String
            aisle: Aisle
          }

          type Aisle @key(fields: "id") @context(name: "deptContext") {
            id: ID!
            region: String
            item: Item
          }

          type Item @key(fields: "id") {
            id: ID!
            # Nearest ancestor (Aisle) must win over grandparent (Department).
            pricedInRegion(region: String @fromContext(field: "$deptContext { region }")): Int
          }

          type Shelf @key(fields: "id") @context(name: "shelfContext") {
            id: ID!
            currency: String
            bin: Bin
          }

          type Bin @key(fields: "id") {
            id: ID!
            products: [ShelfProduct]
          }

          type ShelfProduct @key(fields: "id") {
            id: ID!
            # Context is read through the intermediate Bin wrapper.
            amount(code: String @fromContext(field: "$shelfContext { currency }")): Int
          }

          type A @key(fields: "id") @context(name: "typeContext") {
            id: ID!
            field: String
            someField: String
            child: Child
          }

          type B @key(fields: "id") @context(name: "typeContext") {
            id: ID!
            field: String
            someField: String
            child: Child
          }

          type C @key(fields: "id") @context(name: "typeContext") {
            id: ID!
            field: String
            someOtherField: String
            child: Child
          }

          type Child @key(fields: "id") {
            id: ID!
            prop1(
              arg: String
                @fromContext(
                  field: "$typeContext ... on A { someField } ... on B { someField } ... on C { someOtherField }"
                )
            ): Int
            prop2(arg: String @fromContext(field: "$typeContext { field }")): Int
          }
        `),
        resolvers: {
          Query: {
            department: () => ({
              __typename: 'Department',
              id: 'd1',
              region: 'fromDepartment',
              aisle: {
                __typename: 'Aisle',
                id: 'a1',
                region: 'fromAisle',
                item: { __typename: 'Item', id: 'i1' },
              },
            }),
            shelf: () => ({
              __typename: 'Shelf',
              id: 's1',
              currency: 'GBP',
              bin: {
                __typename: 'Bin',
                id: 'b1',
                products: [
                  { __typename: 'ShelfProduct', id: 'p1' },
                  { __typename: 'ShelfProduct', id: 'p2' },
                ],
              },
            }),
            a: () => ({
              __typename: 'A',
              id: 'a1',
              field: 'fa',
              someField: 'sa',
              child: { __typename: 'Child', id: 'ca' },
            }),
            b: () => ({
              __typename: 'B',
              id: 'b1',
              field: 'fb',
              someField: 'sb',
              child: { __typename: 'Child', id: 'cb' },
            }),
            c: () => ({
              __typename: 'C',
              id: 'c1',
              field: 'fc',
              someOtherField: 'sc',
              child: { __typename: 'Child', id: 'cc' },
            }),
          },
          Department: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'Department', id: ref.id, region: 'fromDepartment' };
            },
          },
          Aisle: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'Aisle', id: ref.id, region: 'fromAisle' };
            },
          },
          Item: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'Item', id: ref.id };
            },
            pricedInRegion(_: unknown, { region }: { region?: string | null }) {
              if (region === 'fromAisle') return 2;
              if (region === 'fromDepartment') return 1;
              return null;
            },
          },
          Shelf: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'Shelf', id: ref.id, currency: 'GBP' };
            },
          },
          Bin: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'Bin', id: ref.id };
            },
          },
          ShelfProduct: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'ShelfProduct', id: ref.id };
            },
            amount(_: unknown, { code }: { code?: string | null }) {
              return code === 'GBP' ? 80 : null;
            },
          },
          A: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'A', id: ref.id, field: 'fa', someField: 'sa' };
            },
          },
          B: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'B', id: ref.id, field: 'fb', someField: 'sb' };
            },
          },
          C: {
            __resolveReference(ref: { id: string }) {
              return {
                __typename: 'C',
                id: ref.id,
                field: 'fc',
                someOtherField: 'sc',
              };
            },
          },
          Child: {
            __resolveReference(ref: { id: string }) {
              return { __typename: 'Child', id: ref.id };
            },
            prop1(_: unknown, { arg }: { arg?: string | null }) {
              if (arg === 'sa') return 1;
              if (arg === 'sb') return 2;
              if (arg === 'sc') return 3;
              return null;
            },
            prop2(_: unknown, { arg }: { arg?: string | null }) {
              if (arg === 'fa') return 10;
              if (arg === 'fb') return 20;
              if (arg === 'fc') return 30;
              return null;
            },
          },
        },
      },
    ]),
  }),
).listen({ port }, () => {
  console.log(`Shop subgraph running at http://localhost:${port}/graphql`);
});
