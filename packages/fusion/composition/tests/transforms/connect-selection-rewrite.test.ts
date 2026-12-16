import { buildSchema } from 'graphql';
import { getDirectiveExtensions, printSchemaWithDirectives } from '@graphql-tools/utils';
import { createFilterTransform } from '../../src/transforms/filter-schema.js';
import { createHoistFieldTransform } from '../../src/transforms/hoist-field.js';
import { createRenameTransform } from '../../src/transforms/rename.js';
import {
  applyHoistAliasToConnectSelection,
  stripFieldsFromConnectSelection,
} from '../../src/transforms/utils.js';

describe('Connectors selection rewrite helpers', () => {
  it('stripFieldsFromConnectSelection removes top-level picks', () => {
    expect(stripFieldsFromConnectSelection('id name email', new Set(['email', 'secret']))).toBe(
      'id name',
    );
  });

  it('applyHoistAliasToConnectSelection appends path alias', () => {
    expect(
      applyHoistAliasToConnectSelection('id profile { name }', ['profile', 'name'], 'name'),
    ).toBe('id profile { name }\nname: profile.name');
  });
});

describe('filter + hoist Connectors selection integration', () => {
  const directives = /* GraphQL */ `
    directive @link(url: String!, import: [String]) repeatable on SCHEMA
    directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
    directive @connect(
      source: String
      http: ConnectHTTP
      selection: String!
    ) repeatable on FIELD_DEFINITION
    directive @inaccessible on FIELD_DEFINITION | OBJECT | INTERFACE | UNION | ARGUMENT_DEFINITION | SCALAR | ENUM | ENUM_VALUE | INPUT_OBJECT | INPUT_FIELD_DEFINITION

    input ConnectHTTP {
      GET: String
    }
    input SourceHTTP {
      baseURL: String!
    }
  `;

  it('filter strips inaccessible fields from @connect selection', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User @connect(source: "rest", http: { GET: "/user" }, selection: "id name email")
      }
      type User {
        id: ID!
        name: String
        email: String
      }
    `);
    const filter = createFilterTransform({
      filters: ['User.!email'],
    });
    const next = filter(schema, { name: 'rest', schema } as any);
    const printed = printSchemaWithDirectives(next);
    expect(printed).toContain('selection:');
    expect(printed).not.toMatch(/selection:\s*"id name email"/);
    expect(printed).toMatch(/selection:\s*"id\\nname"/);
  });

  it('filter mirrors inaccessible onto Connect cycle wrappers and nested selection', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User
          @connect(
            source: "rest"
            http: { GET: "/user" }
            selection: """
            id
            secret
            friends {
              id
              secret
            }
            """
          )
      }
      type User {
        id: ID!
        secret: String
        friends: [User_friends]
      }
      type User_friends {
        id: ID!
        secret: String
      }
    `);
    const friends = schema.getType('User_friends') as any;
    friends.extensions = {
      ...(friends.extensions || {}),
      meshConnectCycleWrapper: true,
      meshConnectCycleOf: 'User',
    };
    const filter = createFilterTransform({
      filters: ['User.!secret'],
    });
    const next = filter(schema, { name: 'rest', schema } as any);
    const printed = printSchemaWithDirectives(next);
    const wrapperSecret = (next.getType('User_friends') as any).getFields().secret;
    expect(getDirectiveExtensions(wrapperSecret)?.inaccessible?.length).toBeGreaterThan(0);
    // Selection must not map the filtered scalar (SDL may still list @inaccessible fields).
    expect(printed).toMatch(/selection:[\s\S]*?\bfriends\b[\s\S]*?\bid\b/);
    expect(printed).not.toMatch(/@connect\([^)]*selection:[^)]*\bsecret\b/);
  });

  it('hides cycle wrappers that only have inaccessible fields', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User
          @connect(
            source: "rest"
            http: { GET: "/user" }
            selection: "id secret friends { secret }"
          )
      }
      type User {
        id: ID!
        secret: String
        friends: [User_friends]
        profile: Profile
      }
      type Profile {
        city: String
      }
      type User_friends {
        secret: String
      }
    `);
    (schema.getType('User_friends') as any).extensions = {
      meshConnectCycleWrapper: true,
      meshConnectCycleOf: 'User',
    };
    const next = createFilterTransform({ filters: ['User.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    expect(
      getDirectiveExtensions(next.getType('User_friends') as any)?.inaccessible?.length,
    ).toBeGreaterThan(0);
    expect(
      getDirectiveExtensions((next.getType('User') as any).getFields().friends)?.inaccessible
        ?.length,
    ).toBeGreaterThan(0);
    expect(
      getDirectiveExtensions((next.getType('User') as any).getFields().profile)?.inaccessible
        ?.length || 0,
    ).toBe(0);
  });

  it('cascades inaccessible when a type only has hidden wrapper fields left', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User
          @connect(source: "rest", http: { GET: "/user" }, selection: "secret friends { secret }")
      }
      type User {
        secret: String
        friends: [User_friends]
      }
      type User_friends {
        secret: String
      }
    `);
    (schema.getType('User_friends') as any).extensions = {
      meshConnectCycleWrapper: true,
      meshConnectCycleOf: 'User',
    };
    const next = createFilterTransform({ filters: ['User.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    expect(
      getDirectiveExtensions(next.getType('User_friends') as any)?.inaccessible?.length,
    ).toBeGreaterThan(0);
    expect(
      getDirectiveExtensions((next.getType('User') as any).getFields().friends)?.inaccessible
        ?.length,
    ).toBeGreaterThan(0);
    expect(
      getDirectiveExtensions(next.getType('User') as any)?.inaccessible?.length,
    ).toBeGreaterThan(0);
    expect(
      getDirectiveExtensions((next.getType('Query') as any).getFields().user)?.inaccessible?.length,
    ).toBeGreaterThan(0);
    // Root types must stay visible to Federation.
    expect(getDirectiveExtensions(next.getType('Query') as any)?.inaccessible?.length || 0).toBe(0);
  });

  it('cascades inaccessible through a long single-field ancestor chain', () => {
    // 70 ancestors would exceed a fixed 64-pass ceiling; bound must follow type-map size.
    const depth = 70;
    const ancestorDecls = Array.from({ length: depth }, (_, i) => {
      const name = `A${i}`;
      const child = i === depth - 1 ? 'User' : `A${i + 1}`;
      return `type ${name} { child: ${child} }`;
    }).join('\n');
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        root: A0
          @connect(source: "rest", http: { GET: "/root" }, selection: "child { child { id } }")
        other: String
      }
      ${ancestorDecls}
      type User {
        secret: String
        friends: [User_friends]
      }
      type User_friends {
        secret: String
      }
    `);
    (schema.getType('User_friends') as any).extensions = {
      meshConnectCycleWrapper: true,
      meshConnectCycleOf: 'User',
    };
    const next = createFilterTransform({ filters: ['User.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    expect(
      getDirectiveExtensions(next.getType('User') as any)?.inaccessible?.length,
    ).toBeGreaterThan(0);
    expect(getDirectiveExtensions(next.getType('A0') as any)?.inaccessible?.length).toBeGreaterThan(
      0,
    );
    expect(
      getDirectiveExtensions((next.getType('Query') as any).getFields().root)?.inaccessible?.length,
    ).toBeGreaterThan(0);
    expect(
      getDirectiveExtensions((next.getType('Query') as any).getFields().other)?.inaccessible
        ?.length || 0,
    ).toBe(0);
  });

  it('strips inaccessible picks on a later sibling of the same return type', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        box: Box
          @connect(
            source: "rest"
            http: { GET: "/box" }
            selection: """
            left {
              id
            }
            right {
              id
              secret
            }
            """
          )
      }
      type Box {
        left: Shared
        right: Shared
      }
      type Shared {
        id: ID!
        secret: String
      }
    `);
    const next = createFilterTransform({ filters: ['Shared.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    const printed = printSchemaWithDirectives(next);
    expect(printed).toMatch(/left\s*\{\s*id\s*\}/);
    expect(printed).toMatch(/right\s*\{\s*id\s*\}/);
    expect(printed).not.toMatch(/right\s*\{[^}]*\bsecret\b/);
  });

  it('splits same-line aliased picks so later public fields stay mapped', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User
          @connect(source: "rest", http: { GET: "/user" }, selection: "secret: secret name")
      }
      type User {
        secret: String
        name: String
      }
    `);
    const next = createFilterTransform({ filters: ['User.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    const printed = printSchemaWithDirectives(next);
    expect(printed).toMatch(/selection:\s*"name"/);
    expect(printed).not.toMatch(/selection:\s*"[^"]*\bsecret\b/);
  });

  it('keeps alias value when filtering the source field (name: secret)', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User @connect(source: "rest", http: { GET: "/user" }, selection: "name: secret")
      }
      type User {
        secret: String
        name: String
      }
    `);
    const next = createFilterTransform({ filters: ['User.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    const printed = printSchemaWithDirectives(next);
    expect(printed).toMatch(/selection:\s*"name: secret"/);
  });

  it('splits distinct-name alias then public pick (secret: rawSecret name)', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User
          @connect(source: "rest", http: { GET: "/user" }, selection: "secret: rawSecret name")
      }
      type User {
        secret: String
        name: String
      }
    `);
    const next = createFilterTransform({ filters: ['User.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    const printed = printSchemaWithDirectives(next);
    expect(printed).toMatch(/selection:\s*"name"/);
    expect(printed).not.toMatch(/\brawSecret\b/);
    expect(printed).not.toMatch(/selection:\s*"[^"]*\bsecret\b/);
  });

  it('keeps aliased ?? expression with the alias when filtering the source field', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User
          @connect(
            source: "rest"
            http: { GET: "/user" }
            selection: "secret: secret ?? \\"fallback\\" name"
          )
      }
      type User {
        secret: String
        name: String
      }
    `);
    const next = createFilterTransform({ filters: ['User.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    const printed = printSchemaWithDirectives(next);
    expect(printed).toMatch(/selection:\s*"name"/);
    expect(printed).not.toMatch(/\?\?/);
    expect(printed).not.toMatch(/fallback/);
    expect(printed).not.toMatch(/selection:\s*"[^"]*\bsecret\b/);
  });

  it('keeps unquoted ?? null operand with the alias when filtering the source field', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User
          @connect(source: "rest", http: { GET: "/user" }, selection: "secret: secret ?? null name")
      }
      type User {
        secret: String
        name: String
      }
    `);
    const next = createFilterTransform({ filters: ['User.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    const printed = printSchemaWithDirectives(next);
    expect(printed).toMatch(/selection:\s*"name"/);
    expect(printed).not.toMatch(/\?\?/);
    expect(printed).not.toMatch(/\bnull\b/);
    expect(printed).not.toMatch(/selection:\s*"[^"]*\bsecret\b/);
  });

  it('strips inaccessible descendants under a self-ref nest of the same type', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        shared: Shared
          @connect(
            source: "rest"
            http: { GET: "/shared" }
            selection: """
            id
            next {
              child {
                id
                secret
              }
            }
            """
          )
      }
      type Shared {
        id: ID!
        next: Shared
        child: Secret
      }
      type Secret {
        id: ID!
        secret: String
      }
    `);
    const next = createFilterTransform({ filters: ['Secret.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    const printed = printSchemaWithDirectives(next);
    expect(printed).toMatch(/child\s*\{\s*id\s*\}/);
    expect(printed).not.toMatch(/child\s*\{[^}]*\bsecret\b/);
  });

  it('does not print meshConnectCycleWrapper as a public SDL directive', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User
          @connect(
            source: "rest"
            http: { GET: "/user" }
            selection: "id secret friends { id secret }"
          )
      }
      type User {
        id: ID!
        secret: String
        friends: [User_friends]
      }
      type User_friends {
        id: ID!
        secret: String
      }
    `);
    (schema.getType('User_friends') as any).extensions = {
      ...(schema.getType('User_friends') as any).extensions,
      meshConnectCycleWrapper: true,
      meshConnectCycleOf: 'User',
      meshConnectCycleField: 'friends',
    };
    const printed = printSchemaWithDirectives(schema);
    expect(printed).not.toMatch(/meshConnectCycleWrapper/);
    const next = createFilterTransform({ filters: ['User.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    const wrapperSecret = (next.getType('User_friends') as any).getFields().secret;
    expect(getDirectiveExtensions(wrapperSecret)?.inaccessible?.length).toBeGreaterThan(0);
    expect(printSchemaWithDirectives(next)).not.toMatch(/meshConnectCycleWrapper/);
  });

  it('mirrors inaccessible onto wrappers after SDL print/reload without a public directive', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User
          @connect(
            source: "rest"
            http: { GET: "/user" }
            selection: "id secret friends { id secret }"
          )
      }
      type User {
        id: ID!
        secret: String
        friends: [User_friends]
      }
      type User_friends {
        id: ID!
        secret: String
      }
    `);
    (schema.getType('User_friends') as any).extensions = {
      ...(schema.getType('User_friends') as any).extensions,
      meshConnectCycleWrapper: true,
      meshConnectCycleOf: 'User',
      meshConnectCycleField: 'friends',
    };
    // Print drops in-memory extensions; recover via Owner_field naming + unique owner.
    const printed = printSchemaWithDirectives(schema);
    expect(printed).not.toMatch(/meshConnectCycleWrapper/);
    const reloaded = buildSchema(printed);
    expect(
      (reloaded.getType('User_friends') as any).extensions?.meshConnectCycleWrapper,
    ).toBeFalsy();
    const next = createFilterTransform({ filters: ['User.!secret'] })(reloaded, {
      name: 'rest',
      schema: reloaded,
    } as any);
    const wrapperSecret = (next.getType('User_friends') as any).getFields().secret;
    expect(getDirectiveExtensions(wrapperSecret)?.inaccessible?.length).toBeGreaterThan(0);
    expect(printSchemaWithDirectives(next)).not.toMatch(/@connect\([^)]*selection:[^)]*\bsecret\b/);
  });

  it('mirrors inaccessible onto wrappers after source type rename', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User
          @connect(
            source: "rest"
            http: { GET: "/user" }
            selection: "id secret friends { id secret }"
          )
      }
      type User {
        id: ID!
        secret: String
        friends: [User_friends]
      }
      type User_friends {
        id: ID!
        secret: String
      }
    `);
    (schema.getType('User_friends') as any).extensions = {
      ...(schema.getType('User_friends') as any).extensions,
      meshConnectCycleWrapper: true,
      meshConnectCycleOf: 'User',
      meshConnectCycleField: 'friends',
    };
    const renamed = createRenameTransform({
      renames: [{ from: { type: 'User' }, to: { type: 'Person' } }],
    })(schema, { name: 'rest', schema } as any);
    expect(renamed.getType('Person')).toBeTruthy();
    const wrapperExt = (renamed.getType('User_friends') as any).extensions;
    expect(wrapperExt?.meshConnectCycleOf).toBe('Person');
    expect(printSchemaWithDirectives(renamed)).not.toMatch(/meshConnectCycleWrapper/);
    const next = createFilterTransform({ filters: ['Person.!secret'] })(renamed, {
      name: 'rest',
      schema: renamed,
    } as any);
    const wrapperSecret = (next.getType('User_friends') as any).getFields().secret;
    expect(getDirectiveExtensions(wrapperSecret)?.inaccessible?.length).toBeGreaterThan(0);
  });

  it('nested strip keeps same-named fields on deeper unfiltered types', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        envelope: Envelope
          @connect(
            source: "rest"
            http: { GET: "/envelope" }
            selection: "user { id secret profile { id secret } }"
          )
      }
      type Envelope {
        user: User
      }
      type User {
        id: ID!
        secret: String
        profile: Profile
      }
      type Profile {
        id: ID!
        secret: String
      }
    `);
    const next = createFilterTransform({ filters: ['User.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    const printed = printSchemaWithDirectives(next);
    expect(printed).toMatch(/profile\s*\{\s*id\s+secret\s*\}/);
    expect(printed).not.toMatch(/user\s*\{\s*id\s+secret\s+profile/);
  });

  it('nested strip ignores braces inside quoted enum remap arms', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        thing: Thing
          @connect(
            source: "rest"
            http: { GET: "/thing" }
            selection: """
            id
            kind: kind->match(["{", "OPEN"], [@, kind])
            secret
            """
          )
      }
      type Thing {
        id: ID!
        kind: String
        secret: String
      }
    `);
    const next = createFilterTransform({ filters: ['Thing.!secret'] })(schema, {
      name: 'rest',
      schema,
    } as any);
    const printed = printSchemaWithDirectives(next);
    expect(printed).toMatch(/kind->match\(\[\\"\{\\", \\"OPEN\\"\]/);
    expect(printed).toMatch(/selection: "id\\nkind:/);
    expect(printed).not.toMatch(/selection: "id\\nkind:[^"]*secret/);
  });

  it('hoist appends selection alias for Connectors return types', () => {
    const schema = buildSchema(/* GraphQL */ `
      ${directives}
      schema
        @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
        @source(name: "rest", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }
      type Query {
        user: User
          @connect(source: "rest", http: { GET: "/user" }, selection: "id profile { name }")
      }
      type User {
        id: ID!
        profile: Profile
      }
      type Profile {
        name: String
      }
    `);
    const hoist = createHoistFieldTransform({
      mapping: [
        {
          typeName: 'User',
          pathConfig: ['profile', 'name'],
          newFieldName: 'name',
        },
      ],
    });
    const next = hoist(schema, { name: 'rest', schema } as any);
    const printed = printSchemaWithDirectives(next);
    expect(printed).toContain('name: profile.name');
  });
});
