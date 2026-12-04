import {
  buildSchema,
  GraphQLEnumType,
  GraphQLObjectType,
  GraphQLSchema,
  GraphQLString,
  print,
} from 'graphql';
import {
  composeSubgraphs,
  createPruneTransform,
  createRenameFieldTransform,
  createRenameTypeTransform,
  getAnnotatedSubgraphs,
} from '../src/index.js';

describe('Composition', () => {
  let aSchema: GraphQLSchema;
  let bSchema: GraphQLSchema;
  beforeEach(() => {
    aSchema = buildSchema(/* GraphQL */ `
      type Query {
        myFoo: Foo!
      }

      type Foo {
        id: ID!
      }
    `);

    bSchema = buildSchema(/* GraphQL */ `
      type Query {
        foo(id: ID!): Foo!
        foos(ids: [ID!]!): [Foo!]!
        foosByFilter(where: FooFilter!): [Foo!]!
      }

      input FooFilter {
        id: ID
        id_in: [ID!]
      }

      type Foo {
        id: ID!
        bar: String!
      }
    `);
  });
  it('composes basic schemas', () => {
    const { supergraphSdl } = composeSubgraphs([
      {
        name: 'A',
        schema: aSchema,
      },
      {
        name: 'B',
        schema: bSchema,
      },
    ]);

    expect(supergraphSdl).toMatchSnapshot();
  });
  it('composes with transforms', () => {
    const prefixTypeTransform = createRenameTypeTransform(
      ({ type, subgraphConfig }) => `${subgraphConfig.name}_${type.name}`,
    );
    const prefixFieldTransform = createRenameFieldTransform(
      ({ fieldName, typeName, subgraphConfig }) =>
        typeName === `${subgraphConfig.name}_Query`
          ? `${subgraphConfig.name}_${fieldName}`
          : fieldName,
    );
    const { supergraphSdl } = composeSubgraphs([
      {
        name: 'A',
        schema: aSchema,
        transforms: [prefixTypeTransform, prefixFieldTransform],
      },
      {
        name: 'B',
        schema: bSchema,
        transforms: [prefixTypeTransform, prefixFieldTransform],
      },
    ]);

    expect(supergraphSdl).toMatchSnapshot();
  });
  it('keeps the directives', () => {
    const { supergraphSdl } = composeSubgraphs([
      {
        name: 'A',
        schema: aSchema,
      },
      {
        name: 'B',
        schema: bSchema,
      },
      {
        name: 'C',
        schema: buildSchema(/* GraphQL */ `
          directive @foo on FIELD_DEFINITION
          type Query {
            cFoo: Foo! @foo
          }

          type Foo {
            id: ID!
          }
        `),
      },
    ]);

    expect(supergraphSdl).toMatchSnapshot();
  });
  it('writes SubgraphConfig.url to @join__graph and keeps upstream @transport location', () => {
    const { supergraphSdl, errors } = composeSubgraphs([
      {
        name: 'users',
        url: 'http://router-facing:4001/graphql',
        schema: buildSchema(/* GraphQL */ `
          schema
            @transport(subgraph: "users", kind: "http", location: "http://upstream:8080/graphql") {
            query: Query
          }
          directive @transport(
            subgraph: String!
            kind: String!
            location: String
          ) repeatable on SCHEMA
          type Query {
            me: String
          }
        `),
      },
    ]);
    expect(errors).toBeUndefined();
    expect(supergraphSdl).toMatch(
      /@join__graph\(name:\s*"users",\s*url:\s*"http:\/\/router-facing:4001\/graphql"\)/,
    );
    expect(supergraphSdl).toMatch(/location:\s*"http:\/\/upstream:8080\/graphql"/);
    expect(supergraphSdl).not.toMatch(
      /@join__graph\(name:\s*"users",\s*url:\s*"http:\/\/upstream:8080\/graphql"\)/,
    );
  });
  it('drops pure http @transport when SubgraphConfig.url matches location', () => {
    const { supergraphSdl, errors } = composeSubgraphs([
      {
        name: 'users',
        url: 'http://localhost:4001/graphql',
        schema: buildSchema(/* GraphQL */ `
          schema
            @transport(subgraph: "users", kind: "http", location: "http://localhost:4001/graphql") {
            query: Query
          }
          directive @transport(
            subgraph: String!
            kind: String!
            location: String
          ) repeatable on SCHEMA
          type Query {
            me: String
          }
        `),
      },
    ]);
    expect(errors).toBeUndefined();
    expect(supergraphSdl).toMatch(
      /@join__graph\(name:\s*"users",\s*url:\s*"http:\/\/localhost:4001\/graphql"\)/,
    );
    expect(supergraphSdl).not.toMatch(/name:\s*"transport"/);
    expect(supergraphSdl).not.toMatch(/(?<!directive )@transport\s*\(/);
  });
  it('prints @composeDirective(name: "@transport") and defines @transport on the subgraph sent to Guild', () => {
    const schema = new GraphQLSchema({
      query: new GraphQLObjectType({
        name: 'Query',
        fields: { me: { type: GraphQLString } },
      }),
      extensions: {
        directives: {
          transport: [
            { subgraph: 'users', kind: 'http', location: 'http://upstream:8080/graphql' },
          ],
        },
      },
    });
    expect(schema.getDirective('transport')).toBeUndefined();
    const annotated = getAnnotatedSubgraphs([
      { name: 'users', url: 'http://router-facing:4001/graphql', schema },
    ]);
    const subgraphSdl = print(annotated[0].typeDefs);
    expect(subgraphSdl).toMatch(/@composeDirective\(name:\s*"@transport"\)/);
    expect(subgraphSdl).toMatch(/directive @transport\(/);
  });
  describe('Pruning', () => {
    it('keeps enums that are only used in directive args', () => {
      const { supergraphSdl } = composeSubgraphs([
        {
          name: 'Test',
          schema: buildSchema(
            /* GraphQL */ `
              directive @test(arg: Test) on FIELD_DEFINITION
              type Query {
                foo: String @test(arg: TEST)
              }
              enum Test {
                TEST
              }
            `,
            { noLocation: true },
          ),
          transforms: [createPruneTransform()],
        },
      ]);
      const schema = buildSchema(supergraphSdl);
      const testEnum = schema.getType('Test');
      expect(testEnum).toBeInstanceOf(GraphQLEnumType);
    });
  });
  describe('Semantic Conventions', () => {
    // Singular
    it('type(key: Key)', () => {
      const foo = buildSchema(/* GraphQL */ `
        type Query {
          foo(id: ID!, barId: ID): Foo!
        }
        type Foo {
          id: ID!
          barId: ID!
        }
      `);
      const bar = buildSchema(/* GraphQL */ `
        type Query {
          foo(id: ID!): Foo!
          bar(id: ID!): Bar!
        }
        type Foo {
          id: ID!
          bar: Bar!
        }
        type Bar {
          id: ID!
        }
      `);
      const baz = buildSchema(
        /* GraphQL */ `
          type Query {
            foo(id: ID!): Foo!
          }
          type Foo @key(fields: "id") {
            id: ID!
          }
        `,
        { assumeValid: true, assumeValidSDL: true },
      );
      const { supergraphSdl, errors } = composeSubgraphs([
        {
          name: 'Foo',
          schema: foo,
        },
        {
          name: 'Bar',
          schema: bar,
        },
        {
          name: 'Baz',
          schema: baz,
        },
      ]);
      if (errors?.length) {
        if (errors.length > 1) {
          throw new AggregateError(errors, errors.map(e => e.message).join('\n'));
        }
        throw errors[0];
      }
      expect(supergraphSdl).toMatchInlineSnapshot(`
schema @link(url:"https://specs.apollo.dev/link/v1.0") @link(url:"https://specs.apollo.dev/join/v0.5" for:EXECUTION) @link(url:"https://graphql.github.io/graphql-federation-spec/v0.0" import:["@lookup"]) @link(url:"https://specs.graphql-mesh.dev/core/v0.1" import:["@merge"]) {query:Query}
directive @join__enumValue(graph:join__Graph!) repeatable on ENUM_VALUE
directive @join__graph(name:String! url:String!) on ENUM_VALUE
directive @join__field(graph:join__Graph requires:join__FieldSet provides:join__FieldSet
type:String external:Boolean override:String usedOverridden:Boolean) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION
directive @join__implements(graph:join__Graph!
interface:String!) repeatable on OBJECT | INTERFACE
directive @join__type(graph:join__Graph! key:join__FieldSet extension:Boolean! = false resolvable:Boolean! = true isInterfaceObject:Boolean! = false) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
directive @join__unionMember(graph:join__Graph! member:String!) repeatable on UNION
scalar join__FieldSet
directive @link(url:String as:String for:link__Purpose import:[link__Import]) repeatable on SCHEMA
scalar link__Import
enum link__Purpose {"""\`SECURITY\` features provide metadata necessary to securely resolve fields.""" SECURITY """\`EXECUTION\` features provide metadata necessary for operation execution.""" EXECUTION}
enum join__Graph {BAR @join__graph(name:"Bar" url:"") BAZ @join__graph(name:"Baz" url:"") FOO @join__graph(name:"Foo" url:"")}
type Query @join__type(graph:BAR) @join__type(graph:BAZ) @join__type(graph:FOO) {foo(id:ID!):Foo! @join__directive(graphs:[BAR] name:"lookup" args:{}) @join__directive(graphs:[FOO] name:"merge" args:{keyField:"id" keyArg:"id"}) bar(id:ID!):Bar! @join__directive(graphs:[BAR] name:"lookup" args:{}) @join__field(graph:BAR)}
type Foo @join__type(graph:BAR key:"id") @join__type(graph:BAZ key:"id") @join__type(graph:FOO key:"id") {id:ID! bar:Bar! @join__field(graph:BAR) barId:ID! @join__field(graph:FOO)}
type Bar @join__type(graph:BAR key:"id") {id:ID!}
directive @join__directive(graphs:[join__Graph!] name:String! args:join__DirectiveArguments) repeatable on SCHEMA | OBJECT | INTERFACE | FIELD_DEFINITION | ARGUMENT_DEFINITION
scalar join__DirectiveArguments

`);
    });
    it('getTypeByKey(key: Key)', () => {
      const foo = buildSchema(/* GraphQL */ `
        type Query {
          getFooById(id: ID!): Foo!
        }
        type Foo {
          id: ID!
        }
      `);
      const bar = buildSchema(/* GraphQL */ `
        type Query {
          getFooById(id: ID!): Foo!
          getBarById(id: ID!): Bar!
        }
        type Foo {
          id: ID!
          bar: Bar!
        }
        type Bar {
          id: ID!
        }
      `);
      const { supergraphSdl, errors } = composeSubgraphs([
        {
          name: 'Foo',
          schema: foo,
        },
        {
          name: 'Bar',
          schema: bar,
        },
      ]);
      if (errors?.length) {
        if (errors.length > 1) {
          throw new AggregateError(errors, errors.map(e => e.message).join('\n'));
        }
        throw errors[0];
      }
      expect(supergraphSdl).toMatchInlineSnapshot(`
schema @link(url:"https://specs.apollo.dev/link/v1.0") @link(url:"https://specs.apollo.dev/join/v0.5" for:EXECUTION) @link(url:"https://graphql.github.io/graphql-federation-spec/v0.0" import:["@lookup"]) {query:Query}
directive @join__enumValue(graph:join__Graph!) repeatable on ENUM_VALUE
directive @join__graph(name:String! url:String!) on ENUM_VALUE
directive @join__field(graph:join__Graph requires:join__FieldSet provides:join__FieldSet
type:String external:Boolean override:String usedOverridden:Boolean) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION
directive @join__implements(graph:join__Graph!
interface:String!) repeatable on OBJECT | INTERFACE
directive @join__type(graph:join__Graph! key:join__FieldSet extension:Boolean! = false resolvable:Boolean! = true isInterfaceObject:Boolean! = false) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
directive @join__unionMember(graph:join__Graph! member:String!) repeatable on UNION
scalar join__FieldSet
directive @link(url:String as:String for:link__Purpose import:[link__Import]) repeatable on SCHEMA
scalar link__Import
enum link__Purpose {"""\`SECURITY\` features provide metadata necessary to securely resolve fields.""" SECURITY """\`EXECUTION\` features provide metadata necessary for operation execution.""" EXECUTION}
enum join__Graph {BAR @join__graph(name:"Bar" url:"") FOO @join__graph(name:"Foo" url:"")}
type Query @join__type(graph:BAR) @join__type(graph:FOO) {getFooById(id:ID!):Foo! @join__directive(graphs:[BAR] name:"lookup" args:{}) @join__directive(graphs:[FOO] name:"lookup" args:{}) getBarById(id:ID!):Bar! @join__directive(graphs:[BAR] name:"lookup" args:{}) @join__field(graph:BAR)}
type Foo @join__type(graph:BAR key:"id") @join__type(graph:FOO key:"id") {id:ID! bar:Bar! @join__field(graph:BAR)}
type Bar @join__type(graph:BAR key:"id") {id:ID!}
directive @join__directive(graphs:[join__Graph!] name:String! args:join__DirectiveArguments) repeatable on SCHEMA | OBJECT | INTERFACE | FIELD_DEFINITION | ARGUMENT_DEFINITION
scalar join__DirectiveArguments

`);
    });
    it('typeById(key: ID!)', () => {
      const foo = buildSchema(/* GraphQL */ `
        type Query {
          fooById(id: ID!): Foo!
        }
        type Foo {
          id: ID!
        }
      `);
      const bar = buildSchema(/* GraphQL */ `
        type Query {
          fooById(id: ID!): Foo!
          barById(id: ID!): Bar!
        }
        type Foo {
          id: ID!
          bar: Bar!
        }
        type Bar {
          id: ID!
        }
      `);
      const { supergraphSdl, errors } = composeSubgraphs([
        {
          name: 'Foo',
          schema: foo,
        },
        {
          name: 'Bar',
          schema: bar,
        },
      ]);
      if (errors?.length) {
        if (errors.length > 1) {
          throw new AggregateError(errors, errors.map(e => e.message).join('\n'));
        }
        throw errors[0];
      }
      expect(supergraphSdl).toMatchInlineSnapshot(`
schema @link(url:"https://specs.apollo.dev/link/v1.0") @link(url:"https://specs.apollo.dev/join/v0.5" for:EXECUTION) @link(url:"https://graphql.github.io/graphql-federation-spec/v0.0" import:["@lookup"]) {query:Query}
directive @join__enumValue(graph:join__Graph!) repeatable on ENUM_VALUE
directive @join__graph(name:String! url:String!) on ENUM_VALUE
directive @join__field(graph:join__Graph requires:join__FieldSet provides:join__FieldSet
type:String external:Boolean override:String usedOverridden:Boolean) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION
directive @join__implements(graph:join__Graph!
interface:String!) repeatable on OBJECT | INTERFACE
directive @join__type(graph:join__Graph! key:join__FieldSet extension:Boolean! = false resolvable:Boolean! = true isInterfaceObject:Boolean! = false) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
directive @join__unionMember(graph:join__Graph! member:String!) repeatable on UNION
scalar join__FieldSet
directive @link(url:String as:String for:link__Purpose import:[link__Import]) repeatable on SCHEMA
scalar link__Import
enum link__Purpose {"""\`SECURITY\` features provide metadata necessary to securely resolve fields.""" SECURITY """\`EXECUTION\` features provide metadata necessary for operation execution.""" EXECUTION}
enum join__Graph {BAR @join__graph(name:"Bar" url:"") FOO @join__graph(name:"Foo" url:"")}
type Query @join__type(graph:BAR) @join__type(graph:FOO) {fooById(id:ID!):Foo! @join__directive(graphs:[BAR] name:"lookup" args:{}) @join__directive(graphs:[FOO] name:"lookup" args:{}) barById(id:ID!):Bar! @join__directive(graphs:[BAR] name:"lookup" args:{}) @join__field(graph:BAR)}
type Foo @join__type(graph:BAR key:"id") @join__type(graph:FOO key:"id") {id:ID! bar:Bar! @join__field(graph:BAR)}
type Bar @join__type(graph:BAR key:"id") {id:ID!}
directive @join__directive(graphs:[join__Graph!] name:String! args:join__DirectiveArguments) repeatable on SCHEMA | OBJECT | INTERFACE | FIELD_DEFINITION | ARGUMENT_DEFINITION
scalar join__DirectiveArguments

`);
    });
    // Plural
    it('types(keys: [Key!]!)', () => {
      const foo = buildSchema(/* GraphQL */ `
        type Query {
          foos(ids: [ID!]!): [Foo!]!
        }
        type Foo {
          id: ID!
        }
      `);
      const bar = buildSchema(/* GraphQL */ `
        type Query {
          foos(ids: [ID!]!): [Foo!]!
          bars(ids: [ID!]!): [Bar!]!
        }
        type Foo {
          id: ID!
          bar: Bar!
        }
        type Bar {
          id: ID!
        }
      `);
      const { supergraphSdl, errors } = composeSubgraphs([
        {
          name: 'Foo',
          schema: foo,
        },
        {
          name: 'Bar',
          schema: bar,
        },
      ]);
      if (errors?.length) {
        if (errors.length > 1) {
          throw new AggregateError(errors, errors.map(e => e.message).join('\n'));
        }
        throw errors[0];
      }
      expect(supergraphSdl).toMatchInlineSnapshot(`
schema @link(url:"https://specs.apollo.dev/link/v1.0") @link(url:"https://specs.apollo.dev/join/v0.5" for:EXECUTION) @link(url:"https://specs.graphql-mesh.dev/core/v0.1" import:["@merge"]) {query:Query}
directive @join__enumValue(graph:join__Graph!) repeatable on ENUM_VALUE
directive @join__graph(name:String! url:String!) on ENUM_VALUE
directive @join__field(graph:join__Graph requires:join__FieldSet provides:join__FieldSet
type:String external:Boolean override:String usedOverridden:Boolean) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION
directive @join__implements(graph:join__Graph!
interface:String!) repeatable on OBJECT | INTERFACE
directive @join__type(graph:join__Graph! key:join__FieldSet extension:Boolean! = false resolvable:Boolean! = true isInterfaceObject:Boolean! = false) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
directive @join__unionMember(graph:join__Graph! member:String!) repeatable on UNION
scalar join__FieldSet
directive @link(url:String as:String for:link__Purpose import:[link__Import]) repeatable on SCHEMA
scalar link__Import
enum link__Purpose {"""\`SECURITY\` features provide metadata necessary to securely resolve fields.""" SECURITY """\`EXECUTION\` features provide metadata necessary for operation execution.""" EXECUTION}
enum join__Graph {BAR @join__graph(name:"Bar" url:"") FOO @join__graph(name:"Foo" url:"")}
type Query @join__type(graph:BAR) @join__type(graph:FOO) {foos(ids:[ID!]!):[Foo!]! @join__directive(graphs:[BAR] name:"merge" args:{keyField:"id" keyArg:"ids"}) @join__directive(graphs:[FOO] name:"merge" args:{keyField:"id" keyArg:"ids"}) bars(ids:[ID!]!):[Bar!]! @join__directive(graphs:[BAR] name:"merge" args:{keyField:"id" keyArg:"ids"}) @join__field(graph:BAR)}
type Foo @join__type(graph:BAR key:"id") @join__type(graph:FOO key:"id") {id:ID! bar:Bar! @join__field(graph:BAR)}
type Bar @join__type(graph:BAR key:"id") {id:ID!}
directive @join__directive(graphs:[join__Graph!] name:String! args:join__DirectiveArguments) repeatable on SCHEMA | OBJECT | INTERFACE | FIELD_DEFINITION | ARGUMENT_DEFINITION
scalar join__DirectiveArguments

`);
    });
    it('getTypesByKeys(keys: [Key!]!)', () => {
      const foo = buildSchema(/* GraphQL */ `
        type Query {
          getFoosByIds(ids: [ID!]!): [Foo!]!
        }
        type Foo {
          id: ID!
        }
      `);
      const bar = buildSchema(/* GraphQL */ `
        type Query {
          getFoosByIds(ids: [ID!]!): [Foo!]!
          getBarsByIds(ids: [ID!]!): [Bar!]!
        }
        type Foo {
          id: ID!
          bar: Bar!
        }
        type Bar {
          id: ID!
        }
      `);
      const { supergraphSdl, errors } = composeSubgraphs([
        {
          name: 'Foo',
          schema: foo,
        },
        {
          name: 'Bar',
          schema: bar,
        },
      ]);
      if (errors?.length) {
        if (errors.length > 1) {
          throw new AggregateError(errors, errors.map(e => e.message).join('\n'));
        }
        throw errors[0];
      }
      expect(supergraphSdl).toMatchInlineSnapshot(`
schema @link(url:"https://specs.apollo.dev/link/v1.0") @link(url:"https://specs.apollo.dev/join/v0.5" for:EXECUTION) @link(url:"https://specs.graphql-mesh.dev/core/v0.1" import:["@merge"]) {query:Query}
directive @join__enumValue(graph:join__Graph!) repeatable on ENUM_VALUE
directive @join__graph(name:String! url:String!) on ENUM_VALUE
directive @join__field(graph:join__Graph requires:join__FieldSet provides:join__FieldSet
type:String external:Boolean override:String usedOverridden:Boolean) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION
directive @join__implements(graph:join__Graph!
interface:String!) repeatable on OBJECT | INTERFACE
directive @join__type(graph:join__Graph! key:join__FieldSet extension:Boolean! = false resolvable:Boolean! = true isInterfaceObject:Boolean! = false) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
directive @join__unionMember(graph:join__Graph! member:String!) repeatable on UNION
scalar join__FieldSet
directive @link(url:String as:String for:link__Purpose import:[link__Import]) repeatable on SCHEMA
scalar link__Import
enum link__Purpose {"""\`SECURITY\` features provide metadata necessary to securely resolve fields.""" SECURITY """\`EXECUTION\` features provide metadata necessary for operation execution.""" EXECUTION}
enum join__Graph {BAR @join__graph(name:"Bar" url:"") FOO @join__graph(name:"Foo" url:"")}
type Query @join__type(graph:BAR) @join__type(graph:FOO) {getFoosByIds(ids:[ID!]!):[Foo!]! @join__directive(graphs:[BAR] name:"merge" args:{keyField:"id" keyArg:"ids"}) @join__directive(graphs:[FOO] name:"merge" args:{keyField:"id" keyArg:"ids"}) getBarsByIds(ids:[ID!]!):[Bar!]! @join__directive(graphs:[BAR] name:"merge" args:{keyField:"id" keyArg:"ids"}) @join__field(graph:BAR)}
type Foo @join__type(graph:BAR key:"id") @join__type(graph:FOO key:"id") {id:ID! bar:Bar! @join__field(graph:BAR)}
type Bar @join__type(graph:BAR key:"id") {id:ID!}
directive @join__directive(graphs:[join__Graph!] name:String! args:join__DirectiveArguments) repeatable on SCHEMA | OBJECT | INTERFACE | FIELD_DEFINITION | ARGUMENT_DEFINITION
scalar join__DirectiveArguments

`);
    });
    it('typesByIds(keys: [ID!]!)', () => {
      const foo = buildSchema(/* GraphQL */ `
        type Query {
          foosByIds(ids: [ID!]!): [Foo!]!
        }
        type Foo {
          id: ID!
        }
      `);
      const bar = buildSchema(/* GraphQL */ `
        type Query {
          foosByIds(ids: [ID!]!): [Foo!]!
          barsByIds(ids: [ID!]!): [Bar!]!
        }
        type Foo {
          id: ID!
          bar: Bar!
        }
        type Bar {
          id: ID!
        }
      `);
      const { supergraphSdl, errors } = composeSubgraphs([
        {
          name: 'Foo',
          schema: foo,
        },
        {
          name: 'Bar',
          schema: bar,
        },
      ]);
      if (errors?.length) {
        if (errors.length > 1) {
          throw new AggregateError(errors, errors.map(e => e.message).join('\n'));
        }
        throw errors[0];
      }
      expect(supergraphSdl).toMatchInlineSnapshot(`
schema @link(url:"https://specs.apollo.dev/link/v1.0") @link(url:"https://specs.apollo.dev/join/v0.5" for:EXECUTION) @link(url:"https://specs.graphql-mesh.dev/core/v0.1" import:["@merge"]) {query:Query}
directive @join__enumValue(graph:join__Graph!) repeatable on ENUM_VALUE
directive @join__graph(name:String! url:String!) on ENUM_VALUE
directive @join__field(graph:join__Graph requires:join__FieldSet provides:join__FieldSet
type:String external:Boolean override:String usedOverridden:Boolean) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION
directive @join__implements(graph:join__Graph!
interface:String!) repeatable on OBJECT | INTERFACE
directive @join__type(graph:join__Graph! key:join__FieldSet extension:Boolean! = false resolvable:Boolean! = true isInterfaceObject:Boolean! = false) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
directive @join__unionMember(graph:join__Graph! member:String!) repeatable on UNION
scalar join__FieldSet
directive @link(url:String as:String for:link__Purpose import:[link__Import]) repeatable on SCHEMA
scalar link__Import
enum link__Purpose {"""\`SECURITY\` features provide metadata necessary to securely resolve fields.""" SECURITY """\`EXECUTION\` features provide metadata necessary for operation execution.""" EXECUTION}
enum join__Graph {BAR @join__graph(name:"Bar" url:"") FOO @join__graph(name:"Foo" url:"")}
type Query @join__type(graph:BAR) @join__type(graph:FOO) {foosByIds(ids:[ID!]!):[Foo!]! @join__directive(graphs:[BAR] name:"merge" args:{keyField:"id" keyArg:"ids"}) @join__directive(graphs:[FOO] name:"merge" args:{keyField:"id" keyArg:"ids"}) barsByIds(ids:[ID!]!):[Bar!]! @join__directive(graphs:[BAR] name:"merge" args:{keyField:"id" keyArg:"ids"}) @join__field(graph:BAR)}
type Foo @join__type(graph:BAR key:"id") @join__type(graph:FOO key:"id") {id:ID! bar:Bar! @join__field(graph:BAR)}
type Bar @join__type(graph:BAR key:"id") {id:ID!}
directive @join__directive(graphs:[join__Graph!] name:String! args:join__DirectiveArguments) repeatable on SCHEMA | OBJECT | INTERFACE | FIELD_DEFINITION | ARGUMENT_DEFINITION
scalar join__DirectiveArguments

`);
    });
    it('typesByIdsList(keys: [ID!]!)', () => {
      const foo = buildSchema(/* GraphQL */ `
        type Query {
          foosByIdsList(ids: [ID!]!): [Foo!]!
        }
        type Foo {
          id: ID!
        }
      `);
      const bar = buildSchema(/* GraphQL */ `
        type Query {
          foosByIdsList(ids: [ID!]!): [Foo!]!
          barsByIdsList(ids: [ID!]!): [Bar!]!
        }
        type Foo {
          id: ID!
          bar: Bar!
        }
        type Bar {
          id: ID!
        }
      `);
      const { supergraphSdl, errors } = composeSubgraphs([
        {
          name: 'Foo',
          schema: foo,
        },
        {
          name: 'Bar',
          schema: bar,
        },
      ]);
      if (errors?.length) {
        if (errors.length > 1) {
          throw new AggregateError(errors, errors.map(e => e.message).join('\n'));
        }
        throw errors[0];
      }
      expect(supergraphSdl).toMatchInlineSnapshot(`
schema @link(url:"https://specs.apollo.dev/link/v1.0") @link(url:"https://specs.apollo.dev/join/v0.5" for:EXECUTION) @link(url:"https://specs.graphql-mesh.dev/core/v0.1" import:["@merge"]) {query:Query}
directive @join__enumValue(graph:join__Graph!) repeatable on ENUM_VALUE
directive @join__graph(name:String! url:String!) on ENUM_VALUE
directive @join__field(graph:join__Graph requires:join__FieldSet provides:join__FieldSet
type:String external:Boolean override:String usedOverridden:Boolean) repeatable on FIELD_DEFINITION | INPUT_FIELD_DEFINITION
directive @join__implements(graph:join__Graph!
interface:String!) repeatable on OBJECT | INTERFACE
directive @join__type(graph:join__Graph! key:join__FieldSet extension:Boolean! = false resolvable:Boolean! = true isInterfaceObject:Boolean! = false) repeatable on OBJECT | INTERFACE | UNION | ENUM | INPUT_OBJECT | SCALAR
directive @join__unionMember(graph:join__Graph! member:String!) repeatable on UNION
scalar join__FieldSet
directive @link(url:String as:String for:link__Purpose import:[link__Import]) repeatable on SCHEMA
scalar link__Import
enum link__Purpose {"""\`SECURITY\` features provide metadata necessary to securely resolve fields.""" SECURITY """\`EXECUTION\` features provide metadata necessary for operation execution.""" EXECUTION}
enum join__Graph {BAR @join__graph(name:"Bar" url:"") FOO @join__graph(name:"Foo" url:"")}
type Query @join__type(graph:BAR) @join__type(graph:FOO) {foosByIdsList(ids:[ID!]!):[Foo!]! @join__directive(graphs:[BAR] name:"merge" args:{keyField:"id" keyArg:"ids"}) @join__directive(graphs:[FOO] name:"merge" args:{keyField:"id" keyArg:"ids"}) barsByIdsList(ids:[ID!]!):[Bar!]! @join__directive(graphs:[BAR] name:"merge" args:{keyField:"id" keyArg:"ids"}) @join__field(graph:BAR)}
type Foo @join__type(graph:BAR key:"id") @join__type(graph:FOO key:"id") {id:ID! bar:Bar! @join__field(graph:BAR)}
type Bar @join__type(graph:BAR key:"id") {id:ID!}
directive @join__directive(graphs:[join__Graph!] name:String! args:join__DirectiveArguments) repeatable on SCHEMA | OBJECT | INTERFACE | FIELD_DEFINITION | ARGUMENT_DEFINITION
scalar join__DirectiveArguments

`);
    });
  });
});
