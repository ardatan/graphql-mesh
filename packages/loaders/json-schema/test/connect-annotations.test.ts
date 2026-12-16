import {
  buildSchema,
  GraphQLEnumType,
  GraphQLInt,
  GraphQLList,
  GraphQLNonNull,
  GraphQLObjectType,
  GraphQLScalarType,
  GraphQLString,
  GraphQLUnionType,
  OperationTypeNode,
  parse,
} from 'graphql';
import { applySelection } from '@graphql-mesh/json-selection';
import { normalizedExecutor } from '@graphql-tools/executor';
import { printSchemaWithDirectives } from '@graphql-tools/utils';
import { Response } from '@whatwg-node/fetch';
import {
  bakePlainUnionEnumSelection,
  buildSelectionForType,
  headersToConnectMappings,
  resolveConnectSelectionLimit,
  toConnectPathTemplate,
} from '../src/connectAnnotations.js';
import { clearMeshEntityRegistries, registerMeshEntityType } from '../src/entityRefs.js';
import { loadGraphQLSchemaFromJSONSchemas } from '../src/loadGraphQLSchemaFromJSONSchemas.js';

describe('Federation Connectors annotations', () => {
  it('dollar-prefixes {request.*} and promotes dotted header templates to from:', () => {
    expect(toConnectPathTemplate('{request.headers.authorization}')).toBe(
      '{$request.headers.authorization}',
    );
    expect(toConnectPathTemplate('Bearer {request.headers.authorization->first}')).toBe(
      'Bearer {$request.headers.authorization->first}',
    );
    expect(
      headersToConnectMappings({
        authorization: '{context.headers.authorization}',
        'x-tenant': '{$request.headers.x-tenant}',
        'x-legacy': '{request.headers.x-legacy}',
        'x-bracket': "{$request.headers['x-tenant']->first}",
        'x-arrow': '{$request.headers.authorization->first}',
        'x-compound': '{$request.headers.authorization}{$args.suffix}',
        'x-default': '{$request.headers.authorization:anon}',
        'x-modifier': '{$request.headers.authorization|uppercase}',
        'x-pointer': '{$request.headers.x-list#/0}',
        'x-fallback': '{$request.headers.x ?? $args.token}',
        'x-padded': '{$request.headers.authorization }',
      }),
    ).toEqual([
      { name: 'authorization', from: 'authorization' },
      { name: 'x-tenant', from: 'x-tenant' },
      { name: 'x-legacy', from: 'x-legacy' },
      { name: 'x-bracket', value: "{$request.headers['x-tenant']->first}" },
      { name: 'x-arrow', value: '{$request.headers.authorization->first}' },
      { name: 'x-compound', value: '{$request.headers.authorization}{$args.suffix}' },
      { name: 'x-default', value: '{$request.headers.authorization:anon}' },
      { name: 'x-modifier', value: '{$request.headers.authorization|uppercase}' },
      { name: 'x-pointer', value: '{$request.headers.x-list#/0}' },
      { name: 'x-fallback', value: '{$request.headers.x ?? $args.token}' },
      { name: 'x-padded', value: '{$request.headers.authorization }' },
    ]);
  });

  it('emits @source and @connect instead of @httpOperation/@transport', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('pets', {
      endpoint: 'http://localhost:3000',
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'pet',
          path: '/pets/{args.id}',
          method: 'GET',
          responseSample: {
            id: '1',
            name: 'Dune',
          },
        },
      ],
      async fetch(url) {
        expect(url).toBe('http://localhost:3000/pets/1');
        return Response.json({ id: '1', name: 'Dune' });
      },
    });

    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toContain('@source');
    expect(sdl).toContain('@connect');
    expect(sdl).toContain('https://specs.apollo.dev/connect/v0.4');
    expect(sdl).not.toContain('@httpOperation');
    // Bare connect: no Mesh `@transport` - Gateway infers kind from @connect/@source.
    expect(sdl).not.toContain('kind: "connect"');
    expect(sdl).not.toContain('@transport');

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          pet(id: "1") {
            id
            name
          }
        }
      `),
    });
    expect(result).toEqual({
      data: {
        pet: {
          id: '1',
          name: 'Dune',
        },
      },
    });
  });

  it('stamps options-only @transport when queryStringOptions are set', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('pets', {
      endpoint: 'http://localhost:3000',
      queryStringOptions: { arrayFormat: 'repeat' },
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'pet',
          path: '/pets/{args.id}',
          method: 'GET',
          responseSample: { id: '1', name: 'Dune' },
        },
      ],
      async fetch() {
        return Response.json({ id: '1', name: 'Dune' });
      },
    });
    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toContain('@transport');
    expect(sdl).toContain('arrayFormat');
    expect(sdl).toContain('repeat');
  });

  it('maps queryParams from queryParamArgMap', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('pets', {
      endpoint: 'http://localhost:3000',
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'pets',
          path: '/pets',
          method: 'GET',
          queryParamArgMap: {
            limit: 'limit',
          },
          argTypeMap: {
            limit: {
              type: 'integer',
            },
          },
          responseSample: [{ id: '1' }],
        },
      ],
      async fetch(url) {
        expect(url).toBe('http://localhost:3000/pets?limit=10');
        return Response.json([{ id: '1' }]);
      },
    });

    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toContain('queryParams:');
    expect(sdl).toContain('limit: $args.limit');
    expect(sdl).toContain('{');

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          pets(limit: 10) {
            id
          }
        }
      `),
    });
    expect(result).toEqual({
      data: {
        pets: [{ id: '1' }],
      },
    });
  });

  it('resolveConnectSelectionLimit: defaults, 0 maxLength, -1 softDepth', () => {
    expect(resolveConnectSelectionLimit()).toEqual({
      maxLength: 12_000,
      softDepth: 2,
      overLimit: 'passthrough',
      passthroughVisitBudget: 250,
    });
    expect(
      resolveConnectSelectionLimit({ maxLength: 0, softDepth: -1, overLimit: 'leavesOnly' }),
    ).toMatchObject({
      maxLength: Number.POSITIVE_INFINITY,
      softDepth: Number.POSITIVE_INFINITY,
      overLimit: 'leavesOnly',
    });
  });

  it('connectSelection.overLimit passthrough prefers leavesOnly rebuild before $', async () => {
    const deepSample: Record<string, unknown> = { id: '1', name: 'n' };
    // Enough nested object fields to exceed a tiny maxLength when expanded.
    for (let i = 0; i < 40; i++) {
      deepSample[`obj${i}`] = { a: 'x', b: 'y', c: 'z' };
    }
    const schema = await loadGraphQLSchemaFromJSONSchemas('big', {
      endpoint: 'http://localhost:3000',
      connectSelection: { maxLength: 80, overLimit: 'passthrough' },
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'thing',
          path: '/thing',
          method: 'GET',
          responseSample: deepSample,
        },
      ],
      async fetch() {
        return Response.json(deepSample);
      },
    });
    const sdl = printSchemaWithDirectives(schema);
    // leavesOnly keeps root scalars under the cap (Router-safe); `$` only if that fails.
    expect(sdl).not.toMatch(/thing[^\n]*selection: "\$"/);
    expect(sdl).toMatch(/selection: """[\s\S]*?\bid\b/);
    expect(sdl).toMatch(/selection: """[\s\S]*?\bname\b/);
  });

  it('passthrough visit-budget truncate rebuilds leavesOnly so sibling objects survive', () => {
    // Simulate FHIR-like: deep nest burns the visit budget before a later object field.
    const schema = buildSchema(/* GraphQL */ `
      type Deep {
        a: String
        b: String
        nest: Deep
      }
      type Name {
        family: String
        given: String
      }
      type Patient {
        id: String
        meta: Deep
        name: Name
        gender: String
      }
    `);
    const limit = resolveConnectSelectionLimit({ overLimit: 'passthrough', maxLength: 50_000 });
    // Tiny budget: Deep recursion exhausts visits before `name`.
    limit.passthroughVisitBudget = 3;
    const sel = buildSelectionForType(schema.getType('Patient') as any, { limit });
    expect(sel).toMatch(/\bname\b/);
    expect(sel).toMatch(/\bfamily\b/);
    expect(sel).toMatch(/\bgender\b/);
    expect(sel).not.toBe('');
  });

  it('cycle-only omission keeps nested sibling expansion (no leavesOnly rebuild)', () => {
    // Root { id, recursive: Root, profile { address { city } } } - recursive is a
    // cycle; siblings must keep full nests. A softDepth-0 rebuild would drop city.
    const schema = buildSchema(/* GraphQL */ `
      type Address {
        city: String
      }
      type Profile {
        address: Address
      }
      type Root {
        id: String
        recursive: Root
        profile: Profile
      }
    `);
    const limit = resolveConnectSelectionLimit({ overLimit: 'passthrough', maxLength: 50_000 });
    const sel = buildSelectionForType(schema.getType('Root') as any, { limit });
    expect(sel).toMatch(/\bid\b/);
    expect(sel).toMatch(/\bprofile\b/);
    expect(sel).toMatch(/\baddress\b/);
    expect(sel).toMatch(/\bcity\b/);
    expect(sel).not.toMatch(/\brecursive\b/);
  });

  it('shared selectionLimit does not leak visitBudgetExhausted into a later cycle-only root', () => {
    const deepSchema = buildSchema(/* GraphQL */ `
      type Deep {
        a: String
        nest: Deep
      }
      type Patient {
        id: String
        meta: Deep
        name: String
      }
    `);
    const rootSchema = buildSchema(/* GraphQL */ `
      type Address {
        city: String
      }
      type Profile {
        address: Address
      }
      type Root {
        id: String
        recursive: Root
        profile: Profile
      }
    `);
    const limit = resolveConnectSelectionLimit({ overLimit: 'passthrough', maxLength: 50_000 });
    // Budget 2: Patient(1) → Deep(2) → nest Deep(3) actually exhausts (assert flag).
    limit.passthroughVisitBudget = 2;
    buildSelectionForType(deepSchema.getType('Patient') as any, { limit });
    expect(limit.visitBudgetExhausted).toBe(true);
    // Next root keeps a normal budget; depth-0 entry must clear the stale flag
    // (do not assign visitBudgetExhausted manually).
    limit.passthroughVisitBudget = 250;
    const sel = buildSelectionForType(rootSchema.getType('Root') as any, { limit });
    expect(sel).toMatch(/\bprofile\b/);
    expect(sel).toMatch(/\baddress\b/);
    expect(sel).toMatch(/\bcity\b/);
    expect(sel).not.toMatch(/\brecursive\b/);
  });

  it.each(['leavesOnly', 'passthrough'] as const)(
    '%s maxLength drops cycle-wrapper nests before softDepth rebuild',
    async overLimit => {
      // Base without the wrapper nest fits under the cap with profile { city }.
      // Adding friends { id name } tips maxLength; prefer omitting the wrapper nest
      // over a softDepth/leavesOnly rebuild that would also drop profile.
      const { SchemaComposer } = await import('graphql-compose');
      const { MESH_CONNECT_CYCLE_WRAPPER_EXT } = await import('../src/breakDirectConnectCycles.js');

      const sc = new SchemaComposer();
      sc.createObjectTC({
        name: 'User_friends',
        fields: { id: 'String', name: 'String' },
        extensions: { [MESH_CONNECT_CYCLE_WRAPPER_EXT]: true },
      });
      sc.createObjectTC({
        name: 'Profile',
        fields: { city: 'String' },
      });
      const user = sc.createObjectTC({
        name: 'User',
        fields: {
          id: 'String',
          friends: {
            type: '[User_friends]',
            extensions: { meshConnectCycleBroken: true },
          },
          profile: 'Profile',
        },
      });
      const gqlUser = user.getType();
      // Compact: sibling-only ≈ `id profile { city }` (~19); full adds friends nest.
      const maxLength = 22;

      const selection = buildSelectionForType(gqlUser as any, {
        limit: resolveConnectSelectionLimit({ maxLength, overLimit }),
      });
      expect(selection).toMatch(/\bprofile\b/);
      expect(selection).toMatch(/\bcity\b/);
      expect(selection).not.toMatch(/\bfriends\b/);
    },
  );

  it.each(['leavesOnly', 'passthrough'] as const)(
    '%s enclosing maxLength drops nested wrapper before leavesOnly fallback',
    async overLimit => {
      const { SchemaComposer } = await import('graphql-compose');
      const { MESH_CONNECT_CYCLE_WRAPPER_EXT } = await import('../src/breakDirectConnectCycles.js');

      const sc = new SchemaComposer();
      sc.createObjectTC({
        name: 'User_friends',
        fields: { id: 'String', name: 'String' },
        extensions: { [MESH_CONNECT_CYCLE_WRAPPER_EXT]: true },
      });
      sc.createObjectTC({
        name: 'Address',
        fields: { city: 'String' },
      });
      sc.createObjectTC({
        name: 'Profile',
        fields: { address: 'Address' },
      });
      sc.createObjectTC({
        name: 'User',
        fields: {
          id: 'String',
          friends: {
            type: '[User_friends]',
            extensions: { meshConnectCycleBroken: true },
          },
        },
      });
      const root = sc.createObjectTC({
        name: 'Root',
        fields: {
          user: 'User',
          profile: 'Profile',
        },
      });
      // Without friends nest: fits. With nested wrapper under user: over cap.
      const without = 'user { id } profile { address { city } }'.replace(/\s+/g, ' ').trim().length;
      const maxLength = without + 2;
      const selection = buildSelectionForType(root.getType() as any, {
        limit: resolveConnectSelectionLimit({ maxLength, overLimit }),
      });
      expect(selection).toMatch(/\bprofile\b/);
      expect(selection).toMatch(/\bcity\b/);
      expect(selection).not.toMatch(/\bfriends\b/);
    },
  );

  it.each(['leavesOnly', 'passthrough'] as const)(
    '%s status-union maxLength drops wrapper nests before typename-only',
    async overLimit => {
      const { SchemaComposer } = await import('graphql-compose');
      const { MESH_CONNECT_CYCLE_WRAPPER_EXT } = await import('../src/breakDirectConnectCycles.js');

      const sc = new SchemaComposer();
      sc.createObjectTC({
        name: 'Ok_friends',
        fields: { id: 'String', name: 'String', city: 'String', note: 'String' },
        extensions: { [MESH_CONNECT_CYCLE_WRAPPER_EXT]: true },
      });
      const ok = sc.createObjectTC({
        name: 'Ok',
        fields: {
          id: 'String',
          message: 'String',
          friends: {
            type: '[Ok_friends]',
            extensions: { meshConnectCycleBroken: true },
          },
        },
      });
      const err = sc.createObjectTC({
        name: 'Err',
        fields: {
          id: 'String',
          message: 'String',
        },
      });
      const result = sc.createUnionTC({
        name: 'Result',
        types: [ok, err],
      });
      const gqlResult = result.getType() as any;
      gqlResult.extensions = {
        ...(gqlResult.extensions || {}),
        directives: {
          statusCodeTypeName: [
            { statusCode: 200, typeName: 'Ok' },
            { statusCode: 400, typeName: 'Err' },
          ],
        },
      };
      // Typename bake + `id` + `message` fit; adding friends nest tips the cap.
      const withoutWrappers =
        '__typename: $status->match([200, "Ok"], [400, "Err"], [@, "Ok"]) id message';
      const withWrappers = `${withoutWrappers} friends { id name city note }`;
      const maxLength = withoutWrappers.length + 5;
      expect(withWrappers.replace(/\s+/g, ' ').trim().length).toBeGreaterThan(maxLength);

      const selection = buildSelectionForType(gqlResult as any, {
        limit: resolveConnectSelectionLimit({ maxLength, overLimit }),
      });
      expect(selection).toMatch(/__typename:/);
      expect(selection).toMatch(/\bid\b/);
      expect(selection).toMatch(/\bmessage\b/);
      expect(selection).not.toMatch(/\bfriends\b/);
    },
  );

  it('connectSelection.overLimit leavesOnly keeps scalar leaves under maxLength', async () => {
    const deepSample: Record<string, unknown> = { id: '1', name: 'n' };
    for (let i = 0; i < 40; i++) {
      deepSample[`obj${i}`] = { a: 'x', b: 'y', c: 'z' };
    }
    const schema = await loadGraphQLSchemaFromJSONSchemas('big', {
      endpoint: 'http://localhost:3000',
      connectSelection: { maxLength: 80, overLimit: 'leavesOnly' },
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'thing',
          path: '/thing',
          method: 'GET',
          responseSample: deepSample,
        },
      ],
      async fetch() {
        return Response.json(deepSample);
      },
    });
    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toMatch(/thing[^\n]*selection: """/);
    expect(sdl).not.toMatch(/thing[^\n]*selection: "\$"/);
    expect(sdl).toMatch(/selection: """[\s\S]*?\bid\b/);
  });

  it('infers entity stubs from parent FK when target type is resolvable', () => {
    clearMeshEntityRegistries();
    registerMeshEntityType('Supplier');
    const schema = buildSchema(/* GraphQL */ `
      type Supplier {
        id: ID
        name: String
      }
      type Product {
        id: ID
        name: String
        supplierId: Int
        supplier: Supplier
      }
    `);
    const selection = buildSelectionForType(schema.getType('Product') as any, {
      limit: resolveConnectSelectionLimit(),
    });
    expect(selection).toContain('supplier: { __typename: $("Supplier") id: supplierId }');
    expect(selection).not.toMatch(/supplier: \{[^}]*\bname\b/);
    expect(selection).toMatch(/\bid\b/);
    expect(selection).toMatch(/\bname\b/);
    clearMeshEntityRegistries();
  });

  it('merges plain oneOf union members with enum ->match (not bare $) (#10198)', () => {
    // Remap via enum `.value` (JSON int), not `@enum(value:)`.
    const Terms = new GraphQLEnumType({
      name: 'Terms',
      values: {
        _0: { value: 0 },
        _30: { value: 30 },
        _60: { value: 60 },
      },
    });
    const Address = new GraphQLObjectType({
      name: 'Address',
      fields: { city: { type: GraphQLString } },
    });
    const Customer = new GraphQLObjectType({
      name: 'Customer',
      extensions: { additionalProperties: false },
      fields: {
        // NonNull exclusive keys are required for a sound presence discriminator.
        id: { type: new GraphQLNonNull(GraphQLString) },
        terms: { type: Terms },
        address: { type: Address },
      },
    });
    const ErrorResponse = new GraphQLObjectType({
      name: 'ErrorResponse',
      extensions: { additionalProperties: false },
      fields: {
        errorCode: { type: new GraphQLNonNull(GraphQLInt) },
        errorMessage: { type: new GraphQLNonNull(GraphQLString) },
      },
    });
    const CustomerOrError = new GraphQLUnionType({
      name: 'CustomerOrError',
      types: [Customer, ErrorResponse],
    });
    // Compose pass 1 keeps `$` so OpenAPI link fields are not finalized early.
    expect(
      buildSelectionForType(CustomerOrError as any, {
        limit: resolveConnectSelectionLimit(),
      }),
    ).toBe('');
    const selection = buildSelectionForType(CustomerOrError as any, {
      limit: resolveConnectSelectionLimit(),
      expandPlainUnions: true,
    });
    expect(selection).toBeTruthy();
    expect(selection).not.toBe('');
    // Dual NonNull exclusives (id + errorCode): only-A / only-B / neither-or-both.
    expect(selection).toMatch(/\.\.\.\s*\$\(id\s*\?\?\s*null\)->match\(/);
    expect(selection).toMatch(/\$\(errorCode\s*\?\?\s*null\)->match\(/);
    expect(selection).toContain('__typename: "Customer"');
    expect(selection).toContain('__typename: "ErrorResponse"');
    expect(selection).toMatch(
      /terms:\s*terms->match\(\[0,\s*"_0"\],\s*\[30,\s*"_30"\],\s*\[60,\s*"_60"\],\s*\[@,\s*@\]\)/,
    );
    expect(selection).toMatch(/\berrorCode\b/);
    expect(selection).toContain('address {');
  });

  it('does not emit abstract spreads when the only exclusives are NonNull lists (#10198)', () => {
    // `[String]!` unwraps to String via getNamedType; must still be rejected so
    // Hive does not project member literals against the tags array left.
    const Tagged = new GraphQLObjectType({
      name: 'Tagged',
      extensions: { additionalProperties: false },
      fields: {
        tags: { type: new GraphQLNonNull(new GraphQLList(GraphQLString)) },
        title: { type: GraphQLString },
      },
    });
    const Coded = new GraphQLObjectType({
      name: 'Coded',
      extensions: { additionalProperties: false },
      fields: {
        codes: { type: new GraphQLNonNull(new GraphQLList(GraphQLInt)) },
        title: { type: GraphQLString },
      },
    });
    const TaggedOrCoded = new GraphQLUnionType({
      name: 'TaggedOrCoded',
      types: [Tagged, Coded],
    });
    const selection = buildSelectionForType(TaggedOrCoded as any, {
      limit: resolveConnectSelectionLimit(),
      expandPlainUnions: true,
    });
    expect(selection).not.toMatch(/\.\.\.\s*\$\(/);
    expect(selection).not.toContain('__typename: "Tagged"');
    expect(selection).not.toContain('__typename: "Coded"');
    expect(selection).toMatch(/\btags\b/);
    expect(selection).toMatch(/\bcodes\b/);
  });

  it('does not emit abstract spreads when the only exclusives are JSON scalars (#10198)', () => {
    const JSONScalar = new GraphQLScalarType({ name: 'JSON' });
    const WithDetail = new GraphQLObjectType({
      name: 'WithDetail',
      extensions: { additionalProperties: false },
      fields: {
        detail: { type: new GraphQLNonNull(JSONScalar) },
        title: { type: GraphQLString },
      },
    });
    const WithCode = new GraphQLObjectType({
      name: 'WithCode',
      extensions: { additionalProperties: false },
      fields: {
        code: { type: new GraphQLNonNull(GraphQLString) },
        title: { type: GraphQLString },
      },
    });
    const DetailOrCode = new GraphQLUnionType({
      name: 'DetailOrCode',
      types: [WithDetail, WithCode],
    });
    // Even though WithCode has a primitive exclusive, both sides need one;
    // JSON-only exclusives on WithDetail block abstract emit.
    const selection = buildSelectionForType(DetailOrCode as any, {
      limit: resolveConnectSelectionLimit(),
      expandPlainUnions: true,
    });
    expect(selection).not.toMatch(/\.\.\.\s*\$\(/);
    expect(selection).not.toContain('__typename: "WithDetail"');
  });

  it('flat-merges shared nested fields from every open union member (#10198)', () => {
    const DetailA = new GraphQLObjectType({
      name: 'DetailA',
      fields: { first: { type: GraphQLString } },
    });
    const DetailB = new GraphQLObjectType({
      name: 'DetailB',
      fields: { second: { type: GraphQLString } },
    });
    const A = new GraphQLObjectType({
      name: 'NestedMergeA',
      fields: {
        x: { type: new GraphQLNonNull(GraphQLString) },
        detail: { type: DetailA },
      },
    });
    const B = new GraphQLObjectType({
      name: 'NestedMergeB',
      fields: {
        y: { type: new GraphQLNonNull(GraphQLString) },
        detail: { type: DetailB },
      },
    });
    const U = new GraphQLUnionType({ name: 'NestedMergeU', types: [A, B] });
    const selection = buildSelectionForType(U as any, {
      limit: resolveConnectSelectionLimit(),
      expandPlainUnions: true,
    });
    expect(selection).not.toMatch(/\.\.\.\s*\$\(/);
    expect(selection).toMatch(/detail\s*\{/);
    expect(selection).toMatch(/\bfirst\b/);
    expect(selection).toMatch(/\bsecond\b/);
  });

  it('status unions bind remapped vs bare shared leaves per status code (#10198)', () => {
    const CodeEnum = new GraphQLEnumType({
      name: 'StatusSharedCode',
      values: {
        _30: { extensions: { directives: { enum: [{ value: 30 }] } } },
      },
    });
    const Ok = new GraphQLObjectType({
      name: 'StatusOk',
      fields: {
        code: { type: CodeEnum },
        msg: { type: GraphQLString },
      },
    });
    const Err = new GraphQLObjectType({
      name: 'StatusErr',
      fields: {
        code: { type: GraphQLInt },
        detail: { type: GraphQLString },
      },
    });
    const U = new GraphQLUnionType({
      name: 'StatusRemapU',
      types: [Ok, Err],
      extensions: {
        directives: {
          statusCodeTypeName: [
            { statusCode: 200, typeName: 'StatusOk' },
            { statusCode: 500, typeName: 'StatusErr' },
          ],
        },
      },
    });
    const selection = buildSelectionForType(U as any, {
      limit: resolveConnectSelectionLimit(),
      expandPlainUnions: true,
    });
    expect(selection).toMatch(/__typename:\s*\$status->match/);
    // Overlapping JSON 30: Ok remaps, Err stays Int, keyed by status.
    // Bare `code` in a match arm is a literal; qualify as `$.code` / `$.code->match`.
    expect(selection).toMatch(
      /code:\s*\$status->match\(\s*\[200,\s*\$\.code->match\([\s\S]*?\[@,\s*@\]\)\s*\],\s*\[500,\s*\$\.code\]/,
    );
    const emptyVars = { args: {}, thisValue: {}, env: {}, context: {} };
    expect(applySelection(selection, { code: 30 }, { vars: emptyVars, status: 200 })).toMatchObject(
      {
        code: '_30',
      },
    );
    expect(applySelection(selection, { code: 30 }, { vars: emptyVars, status: 500 })).toMatchObject(
      {
        code: 30,
      },
    );
    expect(applySelection(selection, { code: 31 }, { vars: emptyVars, status: 500 })).toMatchObject(
      {
        code: 31,
      },
    );
  });

  it('status unions qualify object vs scalar shared field arms (#10198)', () => {
    const DetailOk = new GraphQLObjectType({
      name: 'StatusDetailOk',
      fields: {
        id: {
          type: GraphQLString,
          extensions: { directives: { resolveRootField: [{ field: 'raw' }] } },
        },
      },
    });
    const Ok = new GraphQLObjectType({
      name: 'StatusObjOk',
      fields: {
        detail: { type: DetailOk },
      },
    });
    const Err = new GraphQLObjectType({
      name: 'StatusObjErr',
      fields: {
        detail: { type: GraphQLString },
      },
    });
    const U = new GraphQLUnionType({
      name: 'StatusObjU',
      types: [Ok, Err],
      extensions: {
        directives: {
          statusCodeTypeName: [
            { statusCode: 200, typeName: 'StatusObjOk' },
            { statusCode: 500, typeName: 'StatusObjErr' },
          ],
        },
      },
    });
    const selection = buildSelectionForType(U as any, {
      limit: resolveConnectSelectionLimit(),
      expandPlainUnions: true,
    });
    expect(selection).toMatch(/detail:\s*\$status->match\(\s*\[200,\s*\$\.detail\s*\{/);
    expect(selection).toMatch(/id:\s*raw|id:\s*\$\.?raw|"?id"?:\s*raw/);
    expect(selection).toMatch(/\[500,\s*\$\.detail\]/);
    const emptyVars = { args: {}, thisValue: {}, env: {}, context: {} };
    expect(
      applySelection(selection, { detail: { raw: 'a' } }, { vars: emptyVars, status: 200 }),
    ).toMatchObject({ detail: { id: 'a' } });
    expect(
      applySelection(selection, { detail: 'boom' }, { vars: emptyVars, status: 500 }),
    ).toMatchObject({ detail: 'boom' });
  });

  it('keeps distinct enum remaps when JSON values differ only by quoted spaces (#10198)', () => {
    const SpaceA = new GraphQLEnumType({
      name: 'SpaceEnumA',
      values: {
        a: { extensions: { directives: { enum: [{ value: ' a' }] } } },
      },
    });
    const SpaceB = new GraphQLEnumType({
      name: 'SpaceEnumB',
      values: {
        a: { extensions: { directives: { enum: [{ value: '  a' }] } } },
      },
    });
    const A = new GraphQLObjectType({
      name: 'SpaceDiscA',
      fields: { code: { type: SpaceA }, x: { type: GraphQLString } },
    });
    const B = new GraphQLObjectType({
      name: 'SpaceDiscB',
      fields: { code: { type: SpaceB }, y: { type: GraphQLString } },
    });
    const makeU = (types: GraphQLObjectType[]) =>
      new GraphQLUnionType({
        name: `SpaceDiscU_${types.map(t => t.name).join('_')}`,
        types,
        extensions: {
          directives: {
            discriminator: [
              {
                field: 'kind',
                mapping: [
                  ['a', 'SpaceDiscA'],
                  ['b', 'SpaceDiscB'],
                ],
              },
            ],
          },
        },
      });
    for (const types of [
      [A, B],
      [B, A],
    ]) {
      const selection = buildSelectionForType(makeU(types) as any, {
        limit: resolveConnectSelectionLimit(),
        expandPlainUnions: true,
      });
      // Both spaced JSON values must keep their own ->match arms (not collapse).
      expect(selection).toMatch(/" a"/);
      expect(selection).toMatch(/" {2}a"/);
      const emptyVars = { args: {}, thisValue: {}, env: {}, context: {} };
      expect(
        applySelection(selection, { kind: 'a', code: ' a' }, { vars: emptyVars }),
      ).toMatchObject({ code: 'a' });
      expect(
        applySelection(selection, { kind: 'b', code: '  a' }, { vars: emptyVars }),
      ).toMatchObject({ code: 'a' });
    }
  });

  it('discriminator unions bind remapped vs bare shared leaves per disc value (#10198)', () => {
    const CodeEnum = new GraphQLEnumType({
      name: 'DiscSharedCode',
      values: {
        _30: { extensions: { directives: { enum: [{ value: 30 }] } } },
      },
    });
    const Cat = new GraphQLObjectType({
      name: 'DiscCat',
      fields: {
        code: { type: CodeEnum },
        meow: { type: GraphQLString },
      },
    });
    const Dog = new GraphQLObjectType({
      name: 'DiscDog',
      fields: {
        code: { type: GraphQLInt },
        bark: { type: GraphQLString },
      },
    });
    const U = new GraphQLUnionType({
      name: 'DiscRemapU',
      types: [Cat, Dog],
      extensions: {
        directives: {
          discriminator: [
            {
              field: 'petType',
              mapping: [
                ['cat', 'DiscCat'],
                ['dog', 'DiscDog'],
              ],
            },
          ],
        },
      },
    });
    const selection = buildSelectionForType(U as any, {
      limit: resolveConnectSelectionLimit(),
      expandPlainUnions: true,
    });
    expect(selection).toMatch(/\$\.petType->match/);
    expect(selection).toMatch(
      /code:\s*\$\.petType->match\(\s*\["cat",\s*\$\.code->match\([\s\S]*?\[@,\s*@\]\)\s*\],\s*\["dog",\s*\$\.code\]/,
    );
    const emptyVars = { args: {}, thisValue: {}, env: {}, context: {} };
    expect(
      applySelection(selection, { petType: 'cat', code: 30 }, { vars: emptyVars }),
    ).toMatchObject({ code: '_30' });
    expect(
      applySelection(selection, { petType: 'dog', code: 30 }, { vars: emptyVars }),
    ).toMatchObject({ code: 30 });
  });

  it('bakePlainUnionEnumSelection leavesOnly shrinks over-length abstract spreads (#10198)', () => {
    const A = new GraphQLObjectType({
      name: 'LenA',
      fields: { a: { type: new GraphQLNonNull(GraphQLString) } },
      extensions: { additionalProperties: false },
    });
    const B = new GraphQLObjectType({
      name: 'LenB',
      fields: { b: { type: new GraphQLNonNull(GraphQLString) } },
      extensions: { additionalProperties: false },
    });
    const U = new GraphQLUnionType({ name: 'LenU', types: [A, B] });
    const full = bakePlainUnionEnumSelection('$', U as any, resolveConnectSelectionLimit());
    expect(full).toMatch(/\.\.\.\s*\$\(/);
    expect(full.length).toBeGreaterThan(30);
    const limited = bakePlainUnionEnumSelection(
      '$',
      U as any,
      resolveConnectSelectionLimit({ maxLength: 30, overLimit: 'leavesOnly' }),
    );
    // Over-length abstract spread must not ship; leaves / `$` stay under the cap.
    expect(limited.length).toBeLessThanOrEqual(30);
  });

  it('does not commit a partial abstract spread after the visit budget (#10198)', () => {
    const nestFields: Record<string, { type: GraphQLObjectType | typeof GraphQLString }> = {
      keep: { type: GraphQLString },
    };
    let prev: GraphQLObjectType | undefined;
    for (let i = 0; i < 8; i++) {
      const fields: Record<string, { type: GraphQLObjectType | typeof GraphQLString }> = {
        leaf: { type: GraphQLString },
      };
      if (prev) fields.nest = { type: prev };
      prev = new GraphQLObjectType({ name: `BudgetNest${i}`, fields });
    }
    nestFields.deep = { type: prev! };
    const A = new GraphQLObjectType({
      name: 'BudgetA',
      fields: {
        x: { type: new GraphQLNonNull(GraphQLString) },
        ...nestFields,
      },
      extensions: { additionalProperties: false },
    });
    const B = new GraphQLObjectType({
      name: 'BudgetB',
      fields: { y: { type: new GraphQLNonNull(GraphQLString) } },
      extensions: { additionalProperties: false },
    });
    const U = new GraphQLUnionType({ name: 'BudgetU', types: [A, B] });
    const limit = resolveConnectSelectionLimit({ overLimit: 'passthrough', maxLength: 0 });
    limit.passthroughVisitBudget = 4;
    const baked = bakePlainUnionEnumSelection('$', U as any, limit);
    // Exhausted budget must not leave a truncated spread; fall back to `$`.
    expect(baked).toBe('$');
  });

  it('skips dual-key abstract spread when patternProperties keep a member open (#10198)', () => {
    const A = new GraphQLObjectType({
      name: 'PatternClosedA',
      fields: {
        x: { type: new GraphQLNonNull(GraphQLString) },
        terms: { type: GraphQLInt },
      },
      extensions: { additionalProperties: false },
    });
    const B = new GraphQLObjectType({
      name: 'PatternClosedB',
      fields: {
        y: { type: new GraphQLNonNull(GraphQLString) },
        terms: { type: GraphQLInt },
      },
      // AP:false alone is not closed when patternProperties admit sibling keys.
      extensions: { additionalProperties: false, patternProperties: true },
    });
    const selection = buildSelectionForType(
      new GraphQLUnionType({ name: 'PatternClosedU', types: [A, B] }) as any,
      { limit: resolveConnectSelectionLimit(), expandPlainUnions: true },
    );
    expect(selection).not.toMatch(/\.\.\.\s*\$\(/);
    expect(selection).toMatch(/\bx\b/);
    expect(selection).toMatch(/\by\b/);
  });

  it('prefers bare shared leaf over remapped enum on open flat-merge (#10198)', () => {
    // Open members (no AP:false): flat merge cannot isolate remaps. Prefer bare
    // so Int 30 stays 30 when a sibling enum also uses JSON value 30.
    const CodeEnum = new GraphQLEnumType({
      name: 'SharedCodeEnum',
      values: {
        _30: { extensions: { directives: { enum: [{ value: 30 }] } } },
      },
    });
    const A = new GraphQLObjectType({
      name: 'RemapConflictA',
      fields: {
        x: { type: new GraphQLNonNull(GraphQLString) },
        code: { type: CodeEnum },
      },
    });
    const B = new GraphQLObjectType({
      name: 'RemapConflictB',
      fields: {
        y: { type: new GraphQLNonNull(GraphQLString) },
        code: { type: GraphQLInt },
      },
    });
    const ab = buildSelectionForType(
      new GraphQLUnionType({ name: 'RemapConflictAB', types: [A, B] }) as any,
      { limit: resolveConnectSelectionLimit(), expandPlainUnions: true },
    );
    const ba = buildSelectionForType(
      new GraphQLUnionType({ name: 'RemapConflictBA', types: [B, A] }) as any,
      { limit: resolveConnectSelectionLimit(), expandPlainUnions: true },
    );
    for (const selection of [ab, ba]) {
      expect(selection).not.toMatch(/code:\s*code->match/);
      expect(selection).toMatch(/\bcode\b/);
    }
  });

  it('keeps member-specific enum remap under closed dual-key abstract spread (#10198)', () => {
    const CodeEnum = new GraphQLEnumType({
      name: 'ClosedCodeEnum',
      values: {
        _30: { extensions: { directives: { enum: [{ value: 30 }] } } },
      },
    });
    const A = new GraphQLObjectType({
      name: 'ClosedRemapA',
      extensions: { additionalProperties: false },
      fields: {
        x: { type: new GraphQLNonNull(GraphQLString) },
        code: { type: CodeEnum },
      },
    });
    const B = new GraphQLObjectType({
      name: 'ClosedRemapB',
      extensions: { additionalProperties: false },
      fields: {
        y: { type: new GraphQLNonNull(GraphQLString) },
        code: { type: GraphQLInt },
      },
    });
    const selection = buildSelectionForType(
      new GraphQLUnionType({ name: 'ClosedRemapU', types: [A, B] }) as any,
      { limit: resolveConnectSelectionLimit(), expandPlainUnions: true },
    );
    expect(selection).toMatch(/\.\.\.\s*\$\(/);
    expect(selection).toContain('__typename: "ClosedRemapA"');
    expect(selection).toContain('__typename: "ClosedRemapB"');
    // A arm remaps; B arm stays bare Int.
    expect(selection).toMatch(/code:\s*code->match/);
    expect(selection).toMatch(/\[@,\s*@\]/);
  });

  it('flat-merges nested closed unions under an open parent (no foreign __typename) (#10198)', () => {
    const Phone = new GraphQLObjectType({
      name: 'SpreadPhone',
      extensions: { additionalProperties: false },
      fields: {
        phone: { type: new GraphQLNonNull(GraphQLString) },
        label: { type: GraphQLString },
      },
    });
    const Email = new GraphQLObjectType({
      name: 'SpreadEmail',
      extensions: { additionalProperties: false },
      fields: {
        email: { type: new GraphQLNonNull(GraphQLString) },
        label: { type: GraphQLString },
      },
    });
    const ContactA = new GraphQLUnionType({ name: 'ContactA', types: [Phone, Email] });
    const Fax = new GraphQLObjectType({
      name: 'SpreadFax',
      extensions: { additionalProperties: false },
      fields: {
        fax: { type: new GraphQLNonNull(GraphQLString) },
        label: { type: GraphQLString },
      },
    });
    const Pager = new GraphQLObjectType({
      name: 'SpreadPager',
      extensions: { additionalProperties: false },
      fields: {
        pager: { type: new GraphQLNonNull(GraphQLString) },
        label: { type: GraphQLString },
      },
    });
    const ContactB = new GraphQLUnionType({ name: 'ContactB', types: [Fax, Pager] });
    const A = new GraphQLObjectType({
      name: 'SpreadParentA',
      fields: {
        x: { type: new GraphQLNonNull(GraphQLString) },
        contact: { type: ContactA },
      },
    });
    const B = new GraphQLObjectType({
      name: 'SpreadParentB',
      fields: {
        y: { type: new GraphQLNonNull(GraphQLString) },
        contact: { type: ContactB },
      },
    });
    for (const types of [
      [A, B],
      [B, A],
    ]) {
      const selection = buildSelectionForType(
        new GraphQLUnionType({ name: `SpreadParents_${types[0].name}`, types }) as any,
        { limit: resolveConnectSelectionLimit(), expandPlainUnions: true },
      );
      // Open parent flattens: nested closed unions must not stamp a foreign typename.
      expect(selection).not.toMatch(/\.\.\.\s*\$\(/);
      expect(selection).not.toContain('__typename');
      expect(selection).toMatch(/contact\s*\{/);
      expect(selection).toMatch(/\bphone\b/);
      expect(selection).toMatch(/\bemail\b/);
      expect(selection).toMatch(/\bfax\b/);
      expect(selection).toMatch(/\bpager\b/);
    }
  });

  it('rejects object-valued enum exclusives for abstract dual-key spreads (#10198)', () => {
    const ObjEnum = new GraphQLEnumType({
      name: 'ObjWireEnum',
      values: {
        KIND: { extensions: { directives: { enum: [{ value: { k: 1 } }] } } },
      },
    });
    const A = new GraphQLObjectType({
      name: 'ObjEnumA',
      extensions: { additionalProperties: false },
      fields: {
        kind: { type: new GraphQLNonNull(ObjEnum) },
        name: { type: GraphQLString },
      },
    });
    const B = new GraphQLObjectType({
      name: 'ObjEnumB',
      extensions: { additionalProperties: false },
      fields: {
        code: { type: new GraphQLNonNull(GraphQLInt) },
        msg: { type: GraphQLString },
      },
    });
    const selection = buildSelectionForType(
      new GraphQLUnionType({ name: 'ObjEnumU', types: [A, B] }) as any,
      { limit: resolveConnectSelectionLimit(), expandPlainUnions: true },
    );
    expect(selection).not.toMatch(/\.\.\.\s*\$\(/);
    expect(selection).not.toContain('__typename');
  });

  it('does not treat object braces inside match array args as field bodies (#10198)', () => {
    const CodeA = new GraphQLEnumType({
      name: 'ArrBraceCodeA',
      values: {
        A: { extensions: { directives: { enum: [{ value: [1, { b: 2 }] }] } } },
      },
    });
    const Nested = new GraphQLObjectType({
      name: 'ArrBraceNested',
      fields: { first: { type: GraphQLString } },
    });
    const Left = new GraphQLObjectType({
      name: 'ArrBraceLeft',
      fields: {
        x: { type: new GraphQLNonNull(GraphQLString) },
        code: { type: CodeA },
      },
    });
    const Right = new GraphQLObjectType({
      name: 'ArrBraceRight',
      fields: {
        y: { type: new GraphQLNonNull(GraphQLString) },
        code: { type: Nested },
      },
    });
    const selection = buildSelectionForType(
      new GraphQLUnionType({ name: 'ArrBraceCodes', types: [Left, Right] }) as any,
      { limit: resolveConnectSelectionLimit(), expandPlainUnions: true },
    );
    // Remapped enum must stay a complete `->match` expression (not rebuilt from a
    // prefix that ended at the `{` inside `[1,{"b":2}]`).
    expect(selection).toMatch(/code:\s*code->match\(/);
    expect(selection).toContain('"b"');
  });

  it('does not treat quoted braces inside enum match arms as nested field bodies (#10198)', () => {
    const CodeA = new GraphQLEnumType({
      name: 'BraceCodeA',
      values: {
        A: { extensions: { directives: { enum: [{ value: '{a}' }] } } },
      },
    });
    const CodeB = new GraphQLEnumType({
      name: 'BraceCodeB',
      values: {
        B: { extensions: { directives: { enum: [{ value: '{b}' }] } } },
      },
    });
    const Left = new GraphQLObjectType({
      name: 'BraceLeft',
      fields: {
        x: { type: new GraphQLNonNull(GraphQLString) },
        code: { type: CodeA },
      },
    });
    const Right = new GraphQLObjectType({
      name: 'BraceRight',
      fields: {
        y: { type: new GraphQLNonNull(GraphQLString) },
        code: { type: CodeB },
      },
    });
    const selection = buildSelectionForType(
      new GraphQLUnionType({ name: 'BraceCodes', types: [Left, Right] }) as any,
      { limit: resolveConnectSelectionLimit(), expandPlainUnions: true },
    );
    // Must keep a complete `code: code->match(...)` expression (not a broken `{` prefix).
    expect(selection).toMatch(/code:\s*code->match\(/);
    expect(selection).not.toMatch(/code:\s*code->match\([^)]*\{[^}]*$/m);
    expect(selection).toContain('{a}');
  });

  it('does not emit abstract spreads when oneOf members allow additional properties (#10198)', () => {
    const Customer = new GraphQLObjectType({
      name: 'CustomerOpen',
      fields: {
        id: { type: new GraphQLNonNull(GraphQLString) },
        name: { type: GraphQLString },
      },
    });
    const ErrorResponse = new GraphQLObjectType({
      name: 'ErrorOpen',
      fields: {
        errorCode: { type: new GraphQLNonNull(GraphQLInt) },
        errorMessage: { type: new GraphQLNonNull(GraphQLString) },
      },
    });
    const CustomerOrError = new GraphQLUnionType({
      name: 'CustomerOrErrorOpen',
      types: [Customer, ErrorResponse],
    });
    const selection = buildSelectionForType(CustomerOrError as any, {
      limit: resolveConnectSelectionLimit(),
      expandPlainUnions: true,
    });
    // Without closed membership, dual-key both→null would drop a valid B that
    // also carries A's key; fall back to a flat merge (Mesh resolveType).
    expect(selection).not.toMatch(/\.\.\.\s*\$\(/);
    expect(selection).not.toContain('__typename: "CustomerOpen"');
    expect(selection).not.toContain('__typename: "ErrorOpen"');
    expect(selection).toMatch(/\bid\b/);
    expect(selection).toMatch(/\berrorCode\b/);
  });

  it('bakes exposeResponseMetadata into @connect selection (no @responseMetadata)', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('meta', {
      endpoint: 'http://localhost:3000',
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'thing',
          path: '/thing',
          method: 'GET',
          exposeResponseMetadata: true,
          responseSample: { id: '1', name: 'n' },
        },
      ],
      async fetch() {
        return Response.json(
          { id: '1', name: 'n' },
          { status: 201, statusText: 'Created', headers: { 'x-trace': 'abc' } },
        );
      },
    });

    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toContain('_response:');
    // Block string - embedded `"` prints as-is (not `\"`).
    expect(sdl).toMatch(/method: \$\("GET"\)/);
    expect(sdl).toContain('status: $status');
    expect(sdl).toContain('body: $');
    expect(sdl).not.toContain('$request.url');
    expect(sdl).not.toContain('$statusText');
    expect(sdl).not.toContain('@responseMetadata');

    const result = await normalizedExecutor({
      schema,
      document: parse(/* GraphQL */ `
        query {
          thing {
            id
            name
            _response {
              url
              method
              status
              statusText
              headers
              body
            }
          }
        }
      `),
    });
    expect(result).toEqual({
      data: {
        thing: {
          id: '1',
          name: 'n',
          _response: {
            url: 'http://localhost:3000/thing',
            method: 'GET',
            status: 201,
            statusText: 'Created',
            headers: expect.objectContaining({ 'x-trace': 'abc' }),
            body: { id: '1', name: 'n' },
          },
        },
      },
    });
  });

  it('stamps @pubsubOperation under https://specs.graphql-mesh.dev/pubsub/v0.1 (not core/v0.1)', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('events', {
      endpoint: 'http://localhost:3000',
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'ping',
          path: '/ping',
          method: 'GET',
          responseSample: { ok: true },
        },
        {
          type: OperationTypeNode.SUBSCRIPTION,
          field: 'todoAdded',
          pubsubTopic: 'webhook:post:/webhooks/todo_added',
          responseSample: { id: '1', title: 'Buy milk' },
        },
      ],
    });

    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toContain(
      '@link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubOperation"])',
    );
    expect(sdl).not.toContain('https://specs.graphql-mesh.dev/core/v0.1');
    expect(sdl).toContain('@composeDirective(name: "@pubsubOperation")');
  });

  it('stamps @transport under core/v0.1 and @pubsubOperation under pubsub/v0.1 separately', async () => {
    const schema = await loadGraphQLSchemaFromJSONSchemas('events', {
      endpoint: 'http://localhost:3000',
      queryStringOptions: { arrayFormat: 'repeat' },
      operations: [
        {
          type: OperationTypeNode.QUERY,
          field: 'ping',
          path: '/ping',
          method: 'GET',
          responseSample: { ok: true },
        },
        {
          type: OperationTypeNode.SUBSCRIPTION,
          field: 'todoAdded',
          pubsubTopic: 'webhook:post:/webhooks/todo_added',
          responseSample: { id: '1', title: 'Buy milk' },
        },
      ],
    });

    const sdl = printSchemaWithDirectives(schema);
    expect(sdl).toContain(
      '@link(url: "https://specs.graphql-mesh.dev/core/v0.1", import: ["@transport"])',
    );
    expect(sdl).toContain(
      '@link(url: "https://specs.graphql-mesh.dev/pubsub/v0.1", import: ["@pubsubOperation"])',
    );
  });
});
