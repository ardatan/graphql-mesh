import { buildSchema, execute, parse } from 'graphql';
import { Response } from '@whatwg-node/fetch';
import { processConnectDirectives } from '../src/directives/connect.js';
import { CONNECTOR_DIRECTIVES } from './federation-connectors-helpers.js';

describe('Federation Connectors entities / virtual', () => {
  it('evaluates multi-field virtual connector selections with $args', async () => {
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema {
        query: Query
      }

      type Query {
        rename(id: ID!): Renamed @connect(selection: "id: $args.id")
      }

      type Renamed {
        id: ID
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {});
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          rename(id: "abc") {
            id
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ rename: { id: 'abc' } });
  });

  it('applies selection methods on virtual $args paths (ids->first)', async () => {
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema {
        query: Query
      }

      type Query {
        firstId(ids: [ID!]!): Renamed @connect(selection: "id: $args.ids->first")
      }

      type Renamed {
        id: ID
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {});
    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          firstId(ids: ["a", "b"]) {
            id
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ firstId: { id: 'a' } });
  });

  it('exposes Query._entities from entity:true and type-level @connect (Hive path)', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecomm", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        user(id: ID!): User
          @connect(
            source: "ecomm"
            http: { GET: "/users/{$args.id}" }
            selection: "id name"
            entity: true
          )
      }

      type User @key(fields: "id") {
        id: ID!
        name: String
      }

      type Product
        @key(fields: "id")
        @connect(source: "ecomm", http: { GET: "/products/{$this.id}" }, selection: "id title") {
        id: ID!
        title: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        if (String(url).includes('/users/')) {
          return Response.json({ id: '5', name: 'Ada' });
        }
        return Response.json({ id: '9', title: 'Widget' });
      }) as any,
    });

    expect(schema.getQueryType()?.getFields()._entities).toBeDefined();
    expect(schema.getType('_Entity')).toBeDefined();

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on User {
              id
              name
            }
            ... on Product {
              id
              title
            }
          }
        }
      `),
      variableValues: {
        representations: [
          { __typename: 'User', id: '5' },
          { __typename: 'Product', id: '9' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      _entities: [
        { id: '5', name: 'Ada' },
        { id: '9', title: 'Widget' },
      ],
    });
    expect(urls).toEqual(['https://api.example.com/users/5', 'https://api.example.com/products/9']);
  });

  it('fills missing fields on entity stubs via resolveReference (Hive same-subgraph path)', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "billing", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        getCustomer(id: ID!): Customer
          @connect(
            source: "billing"
            http: { GET: "/customers/{$args.id}" }
            selection: "id name"
            entity: true
          )
        getInvoice(id: ID!): Invoice
          @connect(
            source: "billing"
            http: { GET: "/invoices/{$args.id}" }
            selection: "id customerId customer: { __typename: $(\\"Customer\\") id: customerId }"
          )
      }

      type Customer @key(fields: "id") {
        id: ID!
        name: String
      }

      type Invoice {
        id: ID!
        customerId: ID!
        customer: Customer
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        if (String(url).includes('/customers/')) {
          return Response.json({ id: 'c1', name: 'Ada Lovelace' });
        }
        return Response.json({ id: 'inv1', customerId: 'c1' });
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query {
          getInvoice(id: "inv1") {
            id
            customerId
            customer {
              id
              name
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      getInvoice: {
        id: 'inv1',
        customerId: 'c1',
        customer: { id: 'c1', name: 'Ada Lovelace' },
      },
    });
    expect(urls).toEqual([
      'https://api.example.com/invoices/inv1',
      'https://api.example.com/customers/c1',
    ]);
  });

  it('keeps connector arg metadata when a same-named entity field is hydrated', async () => {
    // Query.product and Product.product share a field name. Stub hydration forwards
    // Product.product's info into resolveReference → Query.product; activeField must
    // compare the full coordinate or the connector's `id` arg metadata is lost.
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "shop", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        product(id: ID!): Product
          @connect(
            source: "shop"
            http: { GET: "/products/{$args.id}" }
            selection: "id name product"
            entity: true
          )
      }

      type Product @key(fields: "id") {
        id: ID!
        name: String
        product: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({
          id: 'p1',
          name: 'Widget',
          product: 'SKU-1',
        });
      }) as any,
    });

    const productType = schema.getType('Product') as any;
    expect(typeof productType.resolveReference).toBe('function');
    // Simulate Hive stub hydration: missing Product.product forwards that field's info.
    const productFields = productType.getFields();
    const productFieldInfo = {
      fieldName: 'product',
      parentType: productType,
      schema,
      returnType: productFields.product.type,
      path: { key: 'product', typename: 'Product' },
      fragments: {},
      graphQLErrors: [],
      rootValue: null,
      operation: null,
      variableValues: {},
    } as any;
    const full = await productType.resolveReference({ id: 'p1' }, {}, productFieldInfo);
    expect(full).toMatchObject({ id: 'p1', name: 'Widget', product: 'SKU-1' });
    expect(urls).toEqual(['https://api.example.com/products/p1']);
  });

  it('promotes bare resolveReference into extensions before _entities mapSchema rebuild', async () => {
    // preserveExistingFieldResolvers accepts a bare Product.resolveReference and skips
    // replacement. Without promoting into Apollo extensions first, installQueryField's
    // mapSchema drops the bare property and remirror cannot restore it — stub hydration
    // then skips the type and missing fields stay null.
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "shop", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        product(id: ID!): Product
          @connect(
            source: "shop"
            http: { GET: "/products/{$args.id}" }
            selection: "id name"
            entity: true
          )
      }

      type Product @key(fields: "id") {
        id: ID!
        name: String
      }
    `;
    const schema = buildSchema(sdl);
    const productBefore = schema.getType('Product') as any;
    const bareResolveReference = (ref: { id: string }) => ({
      id: ref.id,
      name: 'from-bare',
    });
    productBefore.resolveReference = bareResolveReference;
    expect(productBefore.extensions?.apollo?.subgraph?.resolveReference).toBeUndefined();

    const out = processConnectDirectives(schema, {
      preserveExistingFieldResolvers: true,
      globalFetch: (async () => Response.json({ id: 'p1', name: 'ignored' })) as any,
    });
    const productAfter = out.getType('Product') as any;
    expect(typeof productAfter.resolveReference).toBe('function');
    expect(typeof productAfter.extensions?.apollo?.subgraph?.resolveReference).toBe('function');
    expect(productAfter.resolveReference).toBe(
      productAfter.extensions.apollo.subgraph.resolveReference,
    );

    const result = await execute({
      schema: out,
      document: parse(/* GraphQL */ `
        {
          _entities(representations: [{ __typename: "Product", id: "p1" }]) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      _entities: [{ id: 'p1', name: 'from-bare' }],
    });
  });

  it('repairs bare Federation-extracted Query._entities (Hive subgraph path)', async () => {
    // Hive extracts subgraph SDL from the supergraph - Query already has `_entities`
    // with no resolver. processConnectDirectives must install resolveReference dispatch
    // instead of early-returning (otherwise defaultFieldResolver → null → NonNull error).
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      scalar _Any
      union _Entity = Airline
      schema @source(name: "Trippin", http: { baseURL: "https://odata.example.com" }) {
        query: Query
      }

      type Query {
        _entities(representations: [_Any!]!): [_Entity]!
        AirlinesByAirlineCode(AirlineCode: String!): Airline
          @connect(
            source: "Trippin"
            http: { GET: "/Airlines/{$args.AirlineCode}/" }
            selection: "AirlineCode Name"
            entity: true
          )
      }

      type Airline
        @key(fields: "AirlineCode")
        @connect(
          source: "Trippin"
          http: { GET: "/Airlines/{$this.AirlineCode}/" }
          selection: "AirlineCode Name"
          entity: true
        ) {
        AirlineCode: String!
        Name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json({ AirlineCode: 'AA', Name: 'American Airlines' });
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on Airline {
              AirlineCode
              Name
            }
          }
        }
      `),
      variableValues: {
        representations: [{ __typename: 'Airline', AirlineCode: 'AA' }],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      _entities: [{ AirlineCode: 'AA', Name: 'American Airlines' }],
    });
    expect(urls).toEqual(['https://odata.example.com/Airlines/AA/']);
  });

  it('resolves OData-shaped Airline/Person via Query._entities (no Mesh @merge)', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema
        @source(
          name: "Trippin"
          http: {
            baseURL: "https://odata.example.com"
            headers: [{ name: "Accept", value: "application/json;odata.metadata=minimal" }]
          }
        ) {
        query: Query
      }

      type Query {
        AirlinesByAirlineCode(AirlineCode: String!): Airline
          @connect(
            source: "Trippin"
            http: { GET: "/Airlines/{$args.AirlineCode}/" }
            selection: "AirlineCode Name"
            entity: true
          )
      }

      type Airline
        @key(fields: "AirlineCode")
        @connect(
          source: "Trippin"
          http: { GET: "/Airlines/{$this.AirlineCode}/" }
          selection: "AirlineCode Name"
          entity: true
        ) {
        AirlineCode: String!
        Name: String
      }

      type Person
        @key(fields: "UserName")
        @connect(
          source: "Trippin"
          http: { GET: "/People/{$this.UserName}/" }
          selection: "UserName FirstName"
          entity: true
        ) {
        UserName: String!
        FirstName: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        if (String(url).includes('/Airlines/')) {
          return Response.json({ AirlineCode: 'AA', Name: 'American Airlines' });
        }
        return Response.json({ UserName: 'russellwhyte', FirstName: 'Russell' });
      }) as any,
    });

    expect(schema.getQueryType()?.getFields()._entities).toBeDefined();
    const entityUnion = schema.getType('_Entity') as { getTypes?: () => { name: string }[] };
    const entityNames = (entityUnion.getTypes?.() || []).map(t => t.name).sort();
    expect(entityNames).toEqual(['Airline', 'Person']);

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on Airline {
              AirlineCode
              Name
            }
            ... on Person {
              UserName
              FirstName
            }
          }
        }
      `),
      variableValues: {
        representations: [
          { __typename: 'Airline', AirlineCode: 'AA' },
          { __typename: 'Person', UserName: 'russellwhyte' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      _entities: [
        { AirlineCode: 'AA', Name: 'American Airlines' },
        { UserName: 'russellwhyte', FirstName: 'Russell' },
      ],
    });
    expect(urls).toEqual([
      'https://odata.example.com/Airlines/AA/',
      'https://odata.example.com/People/russellwhyte/',
    ]);
  });

  it('type-level $this.id still does one HTTP per distinct entity ref (N+1, not batch)', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(source: "ecom", http: { GET: "/products/{$this.id}" }, selection: "id name") {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        const id = String(url).split('/').pop()!;
        return Response.json({ id, name: `n-${id}` });
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        representations: [
          { __typename: 'Product', id: '1' },
          { __typename: 'Product', id: '2' },
          { __typename: 'Product', id: '3' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    // Distinct keys: three path-templated GETs (no list queryParams). Same-key
    // resolveReference calls in one tick are not coalesced into a batch endpoint.
    expect(urls).toEqual([
      'https://api.example.com/products/1',
      'https://api.example.com/products/2',
      'https://api.example.com/products/3',
    ]);
    expect(result.data).toEqual({
      _entities: [
        { id: '1', name: 'n-1' },
        { id: '2', name: 'n-2' },
        { id: '3', name: 'n-3' },
      ],
    });
  });

  it('uniques repeated $batch keys on the upstream URL and rematches duplicate stubs', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: { GET: "/products", queryParams: "id: $batch.id" }
          selection: "id name"
        ) {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json([{ id: '1', name: 'One' }]);
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        representations: [
          { __typename: 'Product', id: '1' },
          { __typename: 'Product', id: '1' },
          { __typename: 'Product', id: 'missing' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['https://api.example.com/products?id=1&id=missing']);
    expect(result.data).toEqual({
      _entities: [{ id: '1', name: 'One' }, { id: '1', name: 'One' }, null],
    });
  });

  it('batches type-level $batch.queryParams into one HTTP and rematches by key', async () => {
    // Real gateway hop: one `_entities` with N representations (not N separate
    // `_entities` HTTP calls). entitiesResolver maps each rep to resolveReference;
    // `$batch` DataLoader coalesces those loads in the same tick into one HTTP.
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: { GET: "/products", queryParams: "id: $batch.id" }
          selection: "id name"
        ) {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        return Response.json([
          { id: '2', name: 'Two' },
          { id: '1', name: 'One' },
        ]);
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($representations: [_Any!]!) {
          _entities(representations: $representations) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        representations: [
          { __typename: 'Product', id: '1' },
          { __typename: 'Product', id: '2' },
          { __typename: 'Product', id: 'missing' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toHaveLength(1);
    expect(urls[0]).toBe('https://api.example.com/products?id=1&id=2&id=missing');
    expect(result.data).toEqual({
      _entities: [{ id: '1', name: 'One' }, { id: '2', name: 'Two' }, null],
    });
  });

  it('honors batch.maxSize with multiple HTTP chunks', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: { GET: "/products", queryParams: "id: $batch.id" }
          selection: "id name"
          batch: { maxSize: 2 }
        ) {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        const u = new URL(String(url));
        const ids = u.searchParams.getAll('id');
        return Response.json(ids.map(id => ({ id, name: `n-${id}` })));
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        reps: [
          { __typename: 'Product', id: 'a' },
          { __typename: 'Product', id: 'b' },
          { __typename: 'Product', id: 'c' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('id=a');
    expect(urls[0]).toContain('id=b');
    expect(urls[1]).toContain('id=c');
    expect(result.data).toEqual({
      _entities: [
        { id: 'a', name: 'n-a' },
        { id: 'b', name: 'n-b' },
        { id: 'c', name: 'n-c' },
      ],
    });
  });

  it('batches $batch body and headers mappings', async () => {
    const urls: string[] = [];
    const posts: Array<{ body: any; header: string | null }> = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: {
            POST: "/products/batch"
            body: "ids: $batch.id"
            headers: [{ name: "X-Batch-Size", value: "{$batch.id->size}" }]
          }
          selection: "id title: name"
        ) {
        id: ID!
        title: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string, init?: any) => {
        urls.push(String(url));
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        const header = init?.headers?.['x-batch-size'] ?? init?.headers?.['X-Batch-Size'] ?? null;
        posts.push({ body, header: header != null ? String(header) : null });
        return Response.json([
          { id: 'y', name: 'Why' },
          { id: 'x', name: 'Ex' },
        ]);
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on Product {
              id
              title
            }
          }
        }
      `),
      variableValues: {
        reps: [
          { __typename: 'Product', id: 'x' },
          { __typename: 'Product', id: 'y' },
        ],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(urls).toEqual(['https://api.example.com/products/batch']);
    expect(posts).toEqual([{ body: { ids: ['x', 'y'] }, header: '2' }]);
    expect(result.data).toEqual({
      _entities: [
        { id: 'x', title: 'Ex' },
        { id: 'y', title: 'Why' },
      ],
    });
  });

  it('single representation still sends a one-element $batch list (Apollo list shape)', async () => {
    // Federation `_entities` with one rep is normal. `$batch.id` is still a list
    // (`ids: ["solo"]`), not a bare scalar; DataLoader batch fn receives length 1.
    const posts: any[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: { POST: "/products/batch", body: "ids: $batch.id" }
          selection: "id name"
        ) {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (_url: string, init?: any) => {
        posts.push(init?.body ? JSON.parse(String(init.body)) : null);
        return Response.json([{ id: 'solo', name: 'Only' }]);
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        query ($reps: [_Any!]!) {
          _entities(representations: $reps) {
            ... on Product {
              id
              name
            }
          }
        }
      `),
      variableValues: {
        reps: [{ __typename: 'Product', id: 'solo' }],
      },
    });
    expect(result.errors).toBeUndefined();
    expect(posts).toEqual([{ ids: ['solo'] }]);
    expect(result.data).toEqual({ _entities: [{ id: 'solo', name: 'Only' }] });
  });

  it('same-subgraph stubs: N missing-field fills in one tick coalesce to one $batch HTTP', async () => {
    // Hive stub hydration (hydrateEntityStubFieldResolvers) calls resolveReference
    // once per parent when a selected field is absent. DataLoader must key by
    // context (or a stable no-context sentinel), never by `info`, or each field
    // gets its own loader and `$batch` becomes N single-id HTTP calls.
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        reviews: [Review!]!
          @connect(
            source: "ecom"
            http: { GET: "/reviews" }
            selection: "id product: { id: productId }"
          )
      }

      type Review {
        id: ID!
        product: Product
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: { GET: "/products", queryParams: "id: $batch.id" }
          selection: "id name"
        ) {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        const href = String(url);
        urls.push(href);
        if (href.includes('/reviews')) {
          return Response.json([
            { id: 'r1', productId: '1' },
            { id: 'r2', productId: '2' },
            { id: 'r3', productId: '3' },
          ]);
        }
        const u = new URL(href);
        const ids = u.searchParams.getAll('id');
        return Response.json(ids.map(id => ({ id, name: `n-${id}` })));
      }) as any,
    });

    const result = await execute({
      schema,
      document: parse(/* GraphQL */ `
        {
          reviews {
            id
            product {
              id
              name
            }
          }
        }
      `),
    });
    expect(result.errors).toBeUndefined();
    const productUrls = urls.filter(u => u.includes('/products'));
    expect(productUrls).toHaveLength(1);
    expect(productUrls[0]).toContain('id=1');
    expect(productUrls[0]).toContain('id=2');
    expect(productUrls[0]).toContain('id=3');
    expect(result.data).toEqual({
      reviews: [
        { id: 'r1', product: { id: '1', name: 'n-1' } },
        { id: 'r2', product: { id: '2', name: 'n-2' } },
        { id: 'r3', product: { id: '3', name: 'n-3' } },
      ],
    });
  });

  it('separate GraphQL executes do not share the $batch DataLoader across ticks', async () => {
    const urls: string[] = [];
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: { GET: "/products", queryParams: "id: $batch.id" }
          selection: "id name"
        ) {
        id: ID!
        name: String
      }
    `;
    const schema = processConnectDirectives(buildSchema(sdl), {
      globalFetch: (async (url: string) => {
        urls.push(String(url));
        const id = new URL(String(url)).searchParams.get('id')!;
        return Response.json([{ id, name: `n-${id}` }]);
      }) as any,
    });
    const document = parse(/* GraphQL */ `
      query ($reps: [_Any!]!) {
        _entities(representations: $reps) {
          ... on Product {
            id
            name
          }
        }
      }
    `);

    await execute({
      schema,
      document,
      variableValues: { reps: [{ __typename: 'Product', id: '1' }] },
    });
    await execute({
      schema,
      document,
      variableValues: { reps: [{ __typename: 'Product', id: '2' }] },
    });
    expect(urls).toHaveLength(2);
    expect(urls[0]).toContain('id=1');
    expect(urls[1]).toContain('id=2');
  });

  it('rejects type-level @connect that mixes $batch and $this', () => {
    const sdl = /* GraphQL */ `
      ${CONNECTOR_DIRECTIVES}
      schema @source(name: "ecom", http: { baseURL: "https://api.example.com" }) {
        query: Query
      }

      type Query {
        _placeholder: String
      }

      type Product
        @key(fields: "id")
        @connect(
          source: "ecom"
          http: { GET: "/products/{$this.id}", queryParams: "also: $batch.id" }
          selection: "id name"
        ) {
        id: ID!
        name: String
      }
    `;
    expect(() => processConnectDirectives(buildSchema(sdl), {})).toThrow(/\$batch and \$this/);
  });
});
