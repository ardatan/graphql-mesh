import { parse } from 'graphql';
import { createDefaultExecutor, Subschema } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { parseSelectionSet, type ExecutionResult } from '@graphql-tools/utils';
import { encodeEntityReuseHash, representationHash } from '../../src/backbone/execute/entityReuse';
import {
  buildQueryPlan,
  entityBatchKey,
  evaluateRunIf,
  getBackboneExecutorBySchema,
  optimizeQueryPlanForTest,
  orRunIf,
  type PlanDraftNode,
  type StitchRunIf,
} from '../../src/backbone/index';
import { getBatchedMergeEntry } from '../../src/backbone/mergeEntry';
import { tryAbsorbFetches } from '../../src/backbone/plan/optimize/dependsOnCore';
import { CoalesceDepends } from '../../src/backbone/plan/optimize/packCoalesce';
import { mergeMultiPathFetches } from '../../src/backbone/plan/optimize/peelMore';
import {
  getRepresentationIdentity,
  representationIdentity,
} from '../../src/backbone/representationIdentity';
import { getStitchingInfo } from '../../src/getStitchingInfo';
import { stitchSchemas } from '../../src/stitchSchemas';
import { planTree } from './planTree';

async function exec(
  executor: ReturnType<typeof getBackboneExecutorBySchema>,
  request: Parameters<typeof executor>[0],
): Promise<ExecutionResult> {
  return (await executor(request)) as ExecutionResult;
}

describe('representationIdentity', () => {
  it('uses a cheap NUL-joined key for a single string scalar after __typename', () => {
    expect(getRepresentationIdentity({ __typename: 'Product', upc: 'abc' })).toBe(
      'Product\0' + '3:upc\0sabc',
    );
  });

  it('uses a cheap NUL-joined key for a single number scalar after __typename', () => {
    expect(getRepresentationIdentity({ __typename: 'User', id: 42 })).toBe('User\0' + '2:id\0n42');
  });

  it('does not collide field names that embed NUL with adjacent scalars', () => {
    expect(getRepresentationIdentity({ __typename: 'Product', 'a\0sb': 'X' })).not.toBe(
      getRepresentationIdentity({ __typename: 'Product', a: 'b\0sX' }),
    );
  });

  it('gives distinct identities when toJSON returns undefined', () => {
    const a = {
      toJSON() {
        return undefined;
      },
    };
    const b = {
      toJSON() {
        return undefined;
      },
    };
    expect(getRepresentationIdentity(a)).not.toBe(getRepresentationIdentity(b));
    expect(getRepresentationIdentity(a)).toBe(getRepresentationIdentity(a));
  });

  it('does not collide string and number scalars with the same digits', () => {
    expect(getRepresentationIdentity({ __typename: 'User', id: '1' })).not.toBe(
      getRepresentationIdentity({ __typename: 'User', id: 1 }),
    );
  });

  it('falls back to JSON.stringify for boolean, null, and multi-field keys', () => {
    expect(getRepresentationIdentity({ __typename: 'Flag', on: true })).toBe(
      JSON.stringify({ __typename: 'Flag', on: true }),
    );
    expect(getRepresentationIdentity({ __typename: 'Flag', on: null })).toBe(
      JSON.stringify({ __typename: 'Flag', on: null }),
    );
    expect(getRepresentationIdentity({ __typename: 'User', id: '1', region: 'us' })).toBe(
      JSON.stringify({ __typename: 'User', id: '1', region: 'us' }),
    );
  });

  it('falls back to JSON.stringify when __typename is missing', () => {
    expect(getRepresentationIdentity({ id: '1' })).toBe(JSON.stringify({ id: '1' }));
  });

  it('preserves Date identity when JSON.stringify fails and stable fallback runs', () => {
    // Jest setup patches JSON.stringify for bigint; force the catch path explicitly.
    const orig = JSON.stringify.bind(JSON);
    const spy = jest.spyOn(JSON, 'stringify').mockImplementation((value: any, ...args: any[]) => {
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        !(value instanceof Date) &&
        Object.prototype.hasOwnProperty.call(value, 'at')
      ) {
        throw new TypeError('forced stringify failure');
      }
      return orig(value, ...args);
    });
    try {
      const a = getRepresentationIdentity({ tenant: 1, at: new Date(0) });
      const b = getRepresentationIdentity({ tenant: 1, at: new Date(1000) });
      expect(a).not.toBe(b);
      expect(a).toContain('1970-01-01T00:00:00.000Z');
    } finally {
      spy.mockRestore();
    }
  });

  it('throws for non-plain objects the stable fallback cannot encode', () => {
    const orig = JSON.stringify.bind(JSON);
    const spy = jest.spyOn(JSON, 'stringify').mockImplementation((value: any, ...args: any[]) => {
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.prototype.hasOwnProperty.call(value, 'bag')
      ) {
        throw new TypeError('forced stringify failure');
      }
      return orig(value, ...args);
    });
    try {
      const bag = Object.create({ tag: 'weird' });
      bag.x = 1;
      expect(() => getRepresentationIdentity({ bag })).toThrow(/cannot faithfully encode/);
    } finally {
      spy.mockRestore();
    }
  });

  it('encodes sparse array holes as null in the stable fallback', () => {
    const orig = JSON.stringify.bind(JSON);
    const spy = jest.spyOn(JSON, 'stringify').mockImplementation((value: any, ...args: any[]) => {
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.prototype.hasOwnProperty.call(value, 'ids')
      ) {
        throw new TypeError('forced stringify failure');
      }
      return orig(value, ...args);
    });
    try {
      const sparse = Array(1);
      const empty = [] as unknown[];
      expect(getRepresentationIdentity({ ids: sparse })).toBe(
        getRepresentationIdentity({ ids: [null] }),
      );
      expect(getRepresentationIdentity({ ids: sparse })).not.toBe(
        getRepresentationIdentity({ ids: empty }),
      );
    } finally {
      spy.mockRestore();
    }
  });

  it('passes the property key into toJSON like JSON.stringify does', () => {
    const orig = JSON.stringify.bind(JSON);
    const spy = jest.spyOn(JSON, 'stringify').mockImplementation((value: any, ...args: any[]) => {
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.prototype.hasOwnProperty.call(value, 'payload')
      ) {
        throw new TypeError('forced stringify failure');
      }
      return orig(value, ...args);
    });
    try {
      const seen: string[] = [];
      const payload = {
        toJSON(key: string) {
          seen.push(key);
          return { key };
        },
      };
      const encoded = getRepresentationIdentity({ payload });
      expect(seen).toEqual(['payload']);
      expect(encoded).toContain('"key":"payload"');
    } finally {
      spy.mockRestore();
    }
  });

  it('passes array indexes into nested toJSON like JSON.stringify does', () => {
    const orig = JSON.stringify.bind(JSON);
    const spy = jest.spyOn(JSON, 'stringify').mockImplementation((value: any, ...args: any[]) => {
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.prototype.hasOwnProperty.call(value, 'at')
      ) {
        throw new TypeError('forced stringify failure');
      }
      return orig(value, ...args);
    });
    try {
      const seen: string[] = [];
      const value = {
        toJSON(key: string) {
          seen.push(key);
          return key === '0' ? { id: 'a' } : { id: 'b' };
        },
      };
      const encoded = getRepresentationIdentity({ tenant: 1n, at: [value] });
      expect(seen).toEqual(['0']);
      expect(encoded).toContain('"id":"a"');
      expect(encoded).not.toContain('"id":"b"');
    } finally {
      spy.mockRestore();
    }
  });

  it('skips the compact path when the key has a callable toJSON', () => {
    const proto = {
      toJSON(this: { region?: string }) {
        return { __typename: 'Product', id: '1', region: this.region };
      },
    };
    const a = Object.create(proto) as {
      __typename: string;
      id: string;
      region?: string;
    };
    a.__typename = 'Product';
    a.id = '1';
    // Non-enumerable so only `id` would be eligible for compact encoding —
    // asserts the callable-toJSON guard is what distinguishes these keys.
    Object.defineProperty(a, 'region', {
      value: 'us',
      enumerable: false,
      writable: true,
      configurable: true,
    });
    const b = Object.create(proto) as {
      __typename: string;
      id: string;
      region?: string;
    };
    b.__typename = 'Product';
    b.id = '1';
    Object.defineProperty(b, 'region', {
      value: 'eu',
      enumerable: false,
      writable: true,
      configurable: true,
    });
    expect(getRepresentationIdentity(a)).not.toBe(getRepresentationIdentity(b));
    expect(getRepresentationIdentity(a)).toContain('region');
  });

  it('tags bigint so it cannot collide with a JSON number', () => {
    // Jest setup may patch JSON.stringify for bigint; force the catch path.
    const orig = JSON.stringify.bind(JSON);
    const spy = jest.spyOn(JSON, 'stringify').mockImplementation((value: any, ...args: any[]) => {
      if (
        value &&
        typeof value === 'object' &&
        !Array.isArray(value) &&
        Object.prototype.hasOwnProperty.call(value, 'id') &&
        typeof (value as { id: unknown }).id === 'bigint'
      ) {
        throw new TypeError('forced stringify failure');
      }
      return orig(value, ...args);
    });
    try {
      expect(getRepresentationIdentity({ id: 1n })).not.toBe(getRepresentationIdentity({ id: 1 }));
      expect(getRepresentationIdentity({ id: 1n })).toContain('b1');
    } finally {
      spy.mockRestore();
    }
  });

  it('preserves an existing cacheKeyFn when present', () => {
    const cacheKeyFn = (key: { upc: string }) => `fed:${key.upc}`;
    expect(representationIdentity({ __typename: 'Product', upc: 'abc' }, cacheKeyFn)).toBe(
      'fed:abc',
    );
  });

  it('mergeEntry falls back to representation identity when entry cacheKeyFns differ', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          upc: String
        }
        type Query {
          byId(ids: [ID!]!): [Product]!
          byUpc(upcs: [String!]!): [Product]!
        }
      `,
    });
    const subschema = new Subschema({
      schema,
      merge: {
        Product: {
          entryPoints: [
            {
              selectionSet: '{ id }',
              fieldName: 'byId',
              key: (obj: { id?: string }) =>
                obj.id != null ? { __typename: 'Product', id: obj.id } : null,
              argsFromKeys: (keys: readonly any[]) => ({ ids: keys }),
              dataLoaderOptions: { cacheKeyFn: (k: { id: string }) => `id:${k.id}` },
            },
            {
              selectionSet: '{ upc }',
              fieldName: 'byUpc',
              key: (obj: { upc?: string }) =>
                obj.upc != null ? { __typename: 'Product', upc: obj.upc } : null,
              argsFromKeys: (keys: readonly any[]) => ({ upcs: keys }),
              dataLoaderOptions: { cacheKeyFn: (k: { upc: string }) => `upc:${k.upc}` },
            },
          ],
        },
      },
    });
    const entry = getBatchedMergeEntry(subschema, 'Product');
    expect(entry).not.toBeNull();
    const cacheKeyFn = entry!.dataLoaderOptions?.cacheKeyFn;
    expect(cacheKeyFn).toBeDefined();
    const rep = { __typename: 'Product', id: '1' };
    expect(cacheKeyFn!(rep)).toBe(getRepresentationIdentity(rep));
    expect(cacheKeyFn!(rep)).not.toBe('id:1');
  });

  it('does not collide a key value containing ::ctx: with a shorter key plus context', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
        }
        type Query {
          product(id: ID!): Product
        }
      `,
    });
    const subschema = new Subschema({
      schema,
      name: 'products',
      merge: {
        Product: {
          fieldName: 'product',
          selectionSet: '{ id }',
          key: (obj: { id?: string }) =>
            obj.id != null ? { __typename: 'Product', id: obj.id } : null,
          argsFromKeys: (keys: readonly any[]) => ({ ids: keys }),
        },
      },
    });
    const contextG = '[{"arg":"currency","field":"price","value":"USD"}]';
    const ordinaryWithEmbedded = representationHash(
      { id: `a::ctx:${contextG}` },
      subschema,
      'Product',
      null,
    );
    const shorterWithContext = representationHash({ id: 'a' }, subschema, 'Product', contextG);
    expect(ordinaryWithEmbedded).not.toBeNull();
    expect(shorterWithContext).not.toBeNull();
    expect(ordinaryWithEmbedded).not.toBe(shorterWithContext);
  });

  it('does not collide a key value containing embedded NULs with a context suffix', () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
        }
        type Query {
          product(id: ID!): Product
        }
      `,
    });
    const subschema = new Subschema({
      schema,
      name: 'products',
      merge: {
        Product: {
          fieldName: 'product',
          selectionSet: '{ id }',
          key: (obj: { id?: string }) =>
            obj.id != null ? { __typename: 'Product', id: obj.id } : null,
          argsFromKeys: (keys: readonly any[]) => ({ ids: keys }),
        },
      },
    });
    const contextG = 'ctx-payload';
    // Cheap path embeds NULs in the identity; length-prefixed hash keeps
    // base/context unambiguous even when the id itself contains \0ctx\0.
    const ordinaryWithEmbedded = representationHash(
      { id: `a\0ctx\0${contextG}` },
      subschema,
      'Product',
      null,
    );
    const shorterWithContext = representationHash({ id: 'a' }, subschema, 'Product', contextG);
    expect(ordinaryWithEmbedded).not.toBeNull();
    expect(shorterWithContext).not.toBeNull();
    expect(ordinaryWithEmbedded).not.toBe(shorterWithContext);
    expect(ordinaryWithEmbedded).toBe(
      encodeEntityReuseHash(
        'products',
        'Product',
        'rep',
        'Product\0' + '2:id\0sa\0ctx\0ctx-payload',
        null,
      ),
    );
    expect(shorterWithContext).toBe(
      encodeEntityReuseHash('products', 'Product', 'rep', 'Product\0' + '2:id\0sa', contextG),
    );
  });
});

describe('same-path coalesce depends-on table', () => {
  type EntityFetch = Extract<PlanDraftNode, { kind: 'Fetch' }>;

  function createFetches(count: number): EntityFetch[] {
    return Array.from({ length: count }, (_, i) => ({
      kind: 'Fetch',
      subschema: {} as EntityFetch['subschema'],
      entityTypeName: 'Product',
      selectionSet: parseSelectionSet('{ id }'),
      flattenPaths: [[`path${i}`]],
    }));
  }

  it('keeps every relation when fetches are added past the initial capacity', () => {
    const fetches = createFetches(40);
    const position = new Map(fetches.map((fetch, i) => [fetch, i]));
    // Asymmetric, so a row and column mix-up changes the answer.
    const relation = (later: number, earlier: number) => (later * 7 + earlier * 3) % 5 === 0;
    const check = jest.fn((later: EntityFetch, earlier: EntityFetch) =>
      relation(position.get(later)!, position.get(earlier)!),
    );
    const depends = new CoalesceDepends(check, 2);

    // Add one fetch at a time and check it against all known fetches both ways,
    // so existing rows hold results each time they outgrow their capacity.
    for (let added = 0; added < fetches.length; added++) {
      for (let known = 0; known < added; known++) {
        expect(depends.dependsOn(fetches[added]!, fetches[known]!)).toBe(relation(added, known));
        expect(depends.dependsOn(fetches[known]!, fetches[added]!)).toBe(relation(known, added));
      }
    }
    const pairs = fetches.length * (fetches.length - 1);
    expect(check).toHaveBeenCalledTimes(pairs);

    for (let later = 0; later < fetches.length; later++) {
      for (let earlier = 0; earlier < fetches.length; earlier++) {
        if (later !== earlier) {
          expect(depends.dependsOn(fetches[later]!, fetches[earlier]!)).toBe(
            relation(later, earlier),
          );
        }
      }
    }
    // The second read of each pair comes from the table.
    expect(check).toHaveBeenCalledTimes(pairs);
  });

  it('still checks an unread pair after its row grew', () => {
    const fetches = createFetches(20);
    const check = jest.fn(
      (_later: EntityFetch, earlier: EntityFetch) =>
        earlier === fetches[1] || earlier === fetches[19],
    );
    const depends = new CoalesceDepends(check, 2);
    const later = fetches[0]!;
    // Index every fetch without reading a pair whose later side is `later`.
    for (const fetch of fetches.slice(1)) {
      depends.dependsOn(fetch, later);
    }
    check.mockClear();

    expect(depends.dependsOn(later, fetches[1]!)).toBe(true);
    expect(depends.dependsOn(later, fetches[19]!)).toBe(true);
    // Between the two columns: never read, so growth must not report a result.
    expect(depends.dependsOn(later, fetches[10]!)).toBe(false);
    expect(check.mock.calls).toEqual([
      [later, fetches[1]],
      [later, fetches[19]],
      [later, fetches[10]],
    ]);
    expect(depends.dependsOn(later, fetches[1]!)).toBe(true);
    expect(check).toHaveBeenCalledTimes(3);
  });
});

describe('same-path coalesce with repeated paths', () => {
  it('keeps the paths of a fetch when the other one lists a shared path more than once', () => {
    const accounts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          name: String
          city: String
        }
        type Query {
          user(id: ID!): User
        }
      `,
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: accounts,
          merge: {
            User: { fieldName: 'user', selectionSet: '{ id }', args: ({ id }) => ({ id }) },
          },
        },
      ],
    });
    const stitchingInfo = getStitchingInfo(schema)!;
    const subschema = [...stitchingInfo.subschemaMap.values()][0]!;
    const fetchUser = (selection: string, flattenPaths: string[][]): PlanDraftNode => ({
      kind: 'Fetch',
      subschema,
      entityTypeName: 'User',
      selectionSet: parseSelectionSet(selection),
      flattenPaths,
    });
    const optimized = optimizeQueryPlanForTest(
      {
        kind: 'Sequence',
        nodes: [
          fetchUser('{ name }', [['author'], ['author'], ['author']]),
          { ...fetchUser('{ id }', [['product']]), entityTypeName: 'Product' } as PlanDraftNode,
          fetchUser('{ city }', [['author'], ['editor'], ['owner']]),
        ],
      },
      schema,
      stitchingInfo,
    );
    const cityPaths: string[] = [];
    const collect = (node: PlanDraftNode): void => {
      if (node.kind === 'Sequence' || node.kind === 'Parallel') {
        node.nodes.forEach(collect);
      } else if (
        node.kind === 'Fetch' &&
        node.selectionSet.selections.some(s => s.kind === 'Field' && s.name.value === 'city')
      ) {
        cityPaths.push(...(node.flattenPaths ?? []).map(path => path.join('.')));
      }
    };
    collect(optimized);
    expect([...new Set(cityPaths)].sort()).toEqual(['author', 'editor', 'owner']);
  });
});

describe('backbone aggressive BatchFetch + entityReuse', () => {
  function walkBatches(
    n: PlanDraftNode,
    out: Array<Extract<PlanDraftNode, { kind: 'BatchFetch' }>>,
  ) {
    if (n.kind === 'BatchFetch') out.push(n);
    else if (n.kind === 'Parallel' || n.kind === 'Sequence') {
      for (const c of n.nodes) walkBatches(c, out);
    } else if (n.kind === 'Island' && n.continue) walkBatches(n.continue, out);
    else if (n.kind === 'Condition') {
      if (n.ifClause) walkBatches(n.ifClause, out);
      if (n.elseClause) walkBatches(n.elseClause, out);
    }
  }

  function createBookMagazineSchema(inventoryCalls: { n: number }) {
    const products = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Product {
          id: ID!
        }
        type Book implements Product {
          id: ID!
          title: String
        }
        type Magazine implements Product {
          id: ID!
          title: String
        }
        type Query {
          products: [Product]
        }
      `,
      resolvers: {
        Product: {
          __resolveType: (obj: { __typename?: string }) => obj.__typename ?? 'Book',
        },
        Query: {
          products: () => [
            { __typename: 'Book', id: 'b1', title: 'B' },
            { __typename: 'Magazine', id: 'm1', title: 'M' },
          ],
        },
      },
    });
    const inventory = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          inStock: Boolean
        }
        type Magazine {
          id: ID!
          inStock: Boolean
        }
        type Query {
          _book(id: ID!): Book
          _magazine(id: ID!): Magazine
        }
      `,
      resolvers: {
        Query: {
          _book: (_: unknown, { id }: { id: string }) => {
            inventoryCalls.n++;
            return { id, inStock: true };
          },
          _magazine: (_: unknown, { id }: { id: string }) => {
            inventoryCalls.n++;
            return { id, inStock: false };
          },
        },
      },
    });
    return stitchSchemas({
      subschemas: [
        {
          schema: products,
          executor: createDefaultExecutor(products),
          batch: true,
        },
        {
          schema: inventory,
          executor: createDefaultExecutor(inventory),
          merge: {
            Book: {
              fieldName: '_book',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
            Magazine: {
              fieldName: '_magazine',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
  }

  it('BatchFetches concrete Book||Magazine entity nodes under the same root path', () => {
    const schema = createBookMagazineSchema({ n: 0 });
    const document = parse(/* GraphQL */ `
      {
        products {
          id
          ... on Book {
            inStock
          }
          ... on Magazine {
            inStock
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const batches: Array<Extract<PlanDraftNode, { kind: 'BatchFetch' }>> = [];
    walkBatches(planTree(plan), batches);
    expect(batches.length).toBeGreaterThanOrEqual(1);
    const types = new Set(batches.flatMap(b => b.aliases.map(a => a.entityTypeName)));
    expect(types.has('Book')).toBe(true);
    expect(types.has('Magazine')).toBe(true);
    // One HTTP node for both concrete types under products.
    expect(batches[0]!.aliases.length).toBeGreaterThanOrEqual(2);
    expect(plan.plan?.dependencies).toBeDefined();
  });

  function createProductBookSchema(calls: { product: number; book: number }) {
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Product {
          id: ID!
        }
        type Book implements Product {
          id: ID!
          title: String
        }
        type Query {
          products: [Product]
        }
      `,
      resolvers: {
        Product: {
          __resolveType: () => 'Book',
        },
        Query: {
          products: () => [{ __typename: 'Book', id: 'b1', title: 'B' }],
        },
      },
    });
    const inventory = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Product {
          id: ID!
          inStock: Boolean
        }
        type Book implements Product {
          id: ID!
          inStock: Boolean
          pages: Int
        }
        type Query {
          _product(id: ID!): Product
          _book(id: ID!): Book
        }
      `,
      resolvers: {
        Product: {
          __resolveType: () => 'Book',
        },
        Query: {
          _product: (_: unknown, { id }: { id: string }) => {
            calls.product++;
            return {
              __typename: 'Book',
              id,
              inStock: true,
              pages: 10,
            };
          },
          _book: (_: unknown, { id }: { id: string }) => {
            calls.book++;
            return {
              id,
              inStock: true,
              pages: 10,
            };
          },
        },
      },
    });
    return stitchSchemas({
      subschemas: [
        {
          schema: catalog,
          executor: createDefaultExecutor(catalog),
          batch: true,
        },
        {
          schema: inventory,
          executor: createDefaultExecutor(inventory),
          merge: {
            Product: {
              fieldName: '_product',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
            Book: {
              fieldName: '_book',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
  }

  it('coalesces overlapping abstract Product||Book under the same root', () => {
    const schema = createProductBookSchema({ product: 0, book: 0 });
    const plan = buildQueryPlan(
      schema,
      parse(/* GraphQL */ `
        {
          products {
            id
            inStock
            ... on Book {
              pages
            }
          }
        }
      `).definitions[0] as any,
      {},
      undefined,
    );
    expect(plan.incompleteReasons).toEqual(new Set());
    const batches: Array<Extract<PlanDraftNode, { kind: 'BatchFetch' }>> = [];
    walkBatches(planTree(plan), batches);
    const entityFetches: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>> = [];
    const walkFetches = (n: PlanDraftNode) => {
      if (n.kind === 'Fetch' && n.entityTypeName && !n.rootField) {
        entityFetches.push(n);
      } else if (n.kind === 'Parallel' || n.kind === 'Sequence') {
        for (const c of n.nodes) walkFetches(c);
      } else if (n.kind === 'Island' && n.continue) walkFetches(n.continue);
    };
    walkFetches(planTree(plan));
    const fieldNames = (f: Extract<PlanDraftNode, { kind: 'Fetch' }>) => {
      const names = new Set<string>();
      const visit = (ss: (typeof f)['selectionSet']) => {
        for (const s of ss.selections) {
          if (s.kind === 'Field' && s.name.value !== '__typename') {
            names.add(s.name.value);
          } else if (s.kind === 'InlineFragment') {
            visit(s.selectionSet);
          }
        }
      };
      visit(f.selectionSet);
      return names;
    };
    const coveringProduct = entityFetches.find(
      f =>
        f.entityTypeName === 'Product' &&
        f.selectionSet.selections.some(
          s => s.kind === 'InlineFragment' && s.typeCondition?.name.value === 'Book',
        ),
    );
    const unifiedConcrete = entityFetches.find(f => {
      const n = fieldNames(f);
      return n.has('inStock') && n.has('pages');
    });
    const multiBatch = batches.find(b => {
      const types = new Set(b.aliases.map(a => a.entityTypeName));
      return types.has('Product') && types.has('Book');
    });
    // One node (covering Product, unified Book, or Product||Book BatchFetch) —
    // not a lingering Product Fetch beside a Book Fetch under products.
    expect(coveringProduct != null || unifiedConcrete != null || multiBatch != null).toBe(true);
    if (unifiedConcrete || coveringProduct) {
      expect(entityFetches.length).toBe(1);
    }
  });

  it('executes coalesced Product||Book and returns interface + concrete fields', async () => {
    const calls = { product: 0, book: 0 };
    const schema = createProductBookSchema(calls);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, {
      document: parse(/* GraphQL */ `
        {
          products {
            id
            inStock
            ... on Book {
              pages
            }
          }
        }
      `),
      variables: {},
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      products: [{ id: 'b1', inStock: true, pages: 10 }],
    });
    // Covering Product node (or one BatchFetch wave) — not both merge fields.
    expect(calls.product + calls.book).toBe(1);
  });

  it('BatchFetches or covering-coalesces Product||Book||Magazine under products', () => {
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Product {
          id: ID!
        }
        type Book implements Product {
          id: ID!
        }
        type Magazine implements Product {
          id: ID!
        }
        type Query {
          products: [Product]
        }
      `,
      resolvers: {
        Product: {
          __resolveType: (o: { __typename?: string }) => o.__typename ?? 'Book',
        },
        Query: {
          products: () => [
            { __typename: 'Book', id: 'b1' },
            { __typename: 'Magazine', id: 'm1' },
          ],
        },
      },
    });
    const inventory = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Product {
          id: ID!
          inStock: Boolean
        }
        type Book implements Product {
          id: ID!
          inStock: Boolean
          pages: Int
        }
        type Magazine implements Product {
          id: ID!
          inStock: Boolean
          issue: Int
        }
        type Query {
          _product(id: ID!): Product
          _book(id: ID!): Book
          _magazine(id: ID!): Magazine
        }
      `,
      resolvers: {
        Product: {
          __resolveType: (o: { __typename?: string }) => o.__typename ?? 'Book',
        },
        Query: {
          _product: () => ({ __typename: 'Book', id: 'x', inStock: true }),
          _book: () => ({ id: 'b1', inStock: true, pages: 1 }),
          _magazine: () => ({ id: 'm1', inStock: false, issue: 2 }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: catalog,
          executor: createDefaultExecutor(catalog),
          batch: true,
        },
        {
          schema: inventory,
          executor: createDefaultExecutor(inventory),
          merge: {
            Product: {
              fieldName: '_product',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
            Book: {
              fieldName: '_book',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
            Magazine: {
              fieldName: '_magazine',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
    const plan = buildQueryPlan(
      schema,
      parse(/* GraphQL */ `
        {
          products {
            id
            inStock
            ... on Book {
              pages
            }
            ... on Magazine {
              issue
            }
          }
        }
      `).definitions[0] as any,
      {},
      undefined,
    );
    expect(plan.incompleteReasons).toEqual(new Set());
    const batches: Array<Extract<PlanDraftNode, { kind: 'BatchFetch' }>> = [];
    walkBatches(planTree(plan), batches);
    const entityFetches: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>> = [];
    const walkFetches = (n: PlanDraftNode) => {
      if (n.kind === 'Fetch' && n.entityTypeName && !n.rootField) {
        entityFetches.push(n);
      } else if (n.kind === 'Parallel' || n.kind === 'Sequence') {
        for (const c of n.nodes) walkFetches(c);
      } else if (n.kind === 'Island' && n.continue) walkFetches(n.continue);
    };
    walkFetches(planTree(plan));
    const covering = entityFetches.find(
      f =>
        f.entityTypeName === 'Product' &&
        f.selectionSet.selections.some(
          s =>
            s.kind === 'InlineFragment' &&
            (s.typeCondition?.name.value === 'Book' || s.typeCondition?.name.value === 'Magazine'),
        ),
    );
    const multi = batches.find(b => b.aliases.length >= 2);
    // Must not leave three independent same-root entity Fetches.
    expect(covering != null || multi != null || entityFetches.length <= 1).toBe(true);
    if (!covering && !multi) {
      expect(entityFetches.length).toBeLessThanOrEqual(1);
    } else {
      expect(entityFetches.length + (multi ? 0 : 0)).toBeLessThan(3);
    }
  });

  it('executes BatchFetch Book||Magazine and returns stock fields', async () => {
    const calls = { n: 0 };
    const schema = createBookMagazineSchema(calls);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, {
      document: parse(/* GraphQL */ `
        {
          products {
            id
            ... on Book {
              inStock
            }
            ... on Magazine {
              inStock
            }
          }
        }
      `),
      variables: {},
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      products: [
        { id: 'b1', inStock: true },
        { id: 'm1', inStock: false },
      ],
    });
  });

  it('runIf DNF supports || of AND-groups', () => {
    const bookOnly = [[{ variable: 'wantBook', equals: true }]];
    const magOnly = [[{ variable: 'wantMag', equals: true }]];
    const either = orRunIf(bookOnly, magOnly)!;
    expect(either).toHaveLength(2);
    expect(evaluateRunIf(either, { wantBook: true, wantMag: false })).toBe(true);
    expect(evaluateRunIf(either, { wantBook: false, wantMag: true })).toBe(true);
    expect(evaluateRunIf(either, { wantBook: false, wantMag: false })).toBe(false);
    // Complementary single-var OR simplifies to always.
    expect(
      orRunIf([[{ variable: 'v', equals: true }]], [[{ variable: 'v', equals: false }]]),
    ).toBeUndefined();
  });

  it('OR-merges alias runIf onto BatchFetch when complementary root gates coalesce', () => {
    const schema = createBookMagazineSchema({ n: 0 });
    // Root-level skip/include stamps node runIf; Book||Magazine still BatchFetch.
    const document = parse(/* GraphQL */ `
      query ($wantProducts: Boolean!) {
        products @include(if: $wantProducts) {
          id
          ... on Book {
            inStock
          }
          ... on Magazine {
            inStock
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const batches: Array<Extract<PlanDraftNode, { kind: 'BatchFetch' }>> = [];
    walkBatches(planTree(plan), batches);
    const multi = batches.find(
      b =>
        b.aliases.some(a => a.entityTypeName === 'Book') &&
        b.aliases.some(a => a.entityTypeName === 'Magazine'),
    );
    expect(multi).toBeDefined();
    // Shared include gate stamped as DNF AND-group on the batch.
    expect(multi!.runIf).toEqual([[{ variable: 'wantProducts', equals: true }]]);
  });

  it('always-on entity reuse skips redundant node when root already has leaves', async () => {
    let entityCalls = 0;
    const accounts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          name: String
        }
        type Query {
          me: User
          user(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          me: () => {
            entityCalls++;
            return { id: '1', name: 'Ada' };
          },
          user: (_: unknown, { id }: { id: string }) => {
            entityCalls++;
            return { id, name: 'Ada' };
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: accounts,
          executor: createDefaultExecutor(accounts),
          merge: {
            User: {
              fieldName: 'user',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
    const document = parse(/* GraphQL */ `
      {
        me {
          id
          name
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, {
      document,
      variables: {},
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ me: { id: '1', name: 'Ada' } });
    // Root already projected name — reuse must not fire a second user() node.
    expect(entityCalls).toBe(1);
  });

  it('reuses entity fields across parents with the same representation hash', async () => {
    let userCalls = 0;
    const accounts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          name: String
        }
        type Query {
          user(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          user: (_: unknown, { id }: { id: string }) => {
            userCalls++;
            return { id, name: `U-${id}` };
          },
        },
      },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
        }
        type Product {
          id: ID!
          author: User
        }
        type Review {
          id: ID!
          author: User
        }
        type Query {
          product: Product
          review: Review
        }
      `,
      resolvers: {
        Query: {
          product: () => ({ id: 'p1', author: { id: '1' } }),
          review: () => ({ id: 'r1', author: { id: '1' } }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: catalog,
          executor: createDefaultExecutor(catalog),
          batch: true,
        },
        {
          schema: accounts,
          name: 'accounts',
          executor: createDefaultExecutor(accounts),
          merge: {
            User: {
              fieldName: 'user',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, {
      document: parse(/* GraphQL */ `
        {
          product {
            author {
              id
              name
            }
          }
          review {
            author {
              id
              name
            }
          }
        }
      `),
      variables: {},
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      product: { author: { id: '1', name: 'U-1' } },
      review: { author: { id: '1', name: 'U-1' } },
    });
    // Same rep under two parents: at most one merge fetch (batch or reuse).
    expect(userCalls).toBe(1);
  });

  it('does not reuse argument-bearing entity fields seeded from another node', async () => {
    // Root/product author fetches quote(currency: EUR); review author asks for
    // quote with the default currency. The EUR value must not be copied from
    // the entity-reuse cache — arg-bearing fields are omitted from the seed.
    let quoteCalls = 0;
    const currencies: string[] = [];
    const accounts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
          quote(currency: String = "USD"): String
        }
        type Query {
          user(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          user: (_: unknown, { id }: { id: string }) => ({ id }),
        },
        User: {
          quote: (_: unknown, { currency }: { currency: string }) => {
            quoteCalls++;
            currencies.push(currency);
            return `q-${currency}`;
          },
        },
      },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
        }
        type Product {
          id: ID!
          author: User
        }
        type Review {
          id: ID!
          author: User
        }
        type Query {
          product: Product
          review: Review
        }
      `,
      resolvers: {
        Query: {
          product: () => ({ id: 'p1', author: { id: '1' } }),
          review: () => ({ id: 'r1', author: { id: '1' } }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: catalog,
          executor: createDefaultExecutor(catalog),
          batch: true,
        },
        {
          schema: accounts,
          name: 'accounts',
          executor: createDefaultExecutor(accounts),
          merge: {
            User: {
              fieldName: 'user',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, {
      document: parse(/* GraphQL */ `
        {
          product {
            author {
              id
              quote(currency: "EUR")
            }
          }
          review {
            author {
              id
              quote
            }
          }
        }
      `),
      variables: {},
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      product: { author: { id: '1', quote: 'q-EUR' } },
      review: { author: { id: '1', quote: 'q-USD' } },
    });
    // Must fire a node for the default-currency quote — not reuse EUR.
    expect(quoteCalls).toBe(2);
    expect(currencies).toEqual(expect.arrayContaining(['EUR', 'USD']));
  });

  it('reuses nested entity selections across parents with the same rep hash', async () => {
    let userCalls = 0;
    const accounts = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          bio: String
        }
        type User {
          id: ID!
          profile: Profile
        }
        type Query {
          user(id: ID!): User
        }
      `,
      resolvers: {
        Query: {
          user: (_: unknown, { id }: { id: string }) => {
            userCalls++;
            return { id, profile: { bio: `bio-${id}` } };
          },
        },
      },
    });
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type User {
          id: ID!
        }
        type Product {
          id: ID!
          author: User
        }
        type Review {
          id: ID!
          author: User
        }
        type Query {
          product: Product
          review: Review
        }
      `,
      resolvers: {
        Query: {
          product: () => ({ id: 'p1', author: { id: '1' } }),
          review: () => ({ id: 'r1', author: { id: '1' } }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: catalog,
          executor: createDefaultExecutor(catalog),
          batch: true,
        },
        {
          schema: accounts,
          name: 'accounts',
          executor: createDefaultExecutor(accounts),
          merge: {
            User: {
              fieldName: 'user',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, {
      document: parse(/* GraphQL */ `
        {
          product {
            author {
              id
              profile {
                bio
              }
            }
          }
          review {
            author {
              id
              profile {
                bio
              }
            }
          }
        }
      `),
      variables: {},
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      product: { author: { id: '1', profile: { bio: 'bio-1' } } },
      review: { author: { id: '1', profile: { bio: 'bio-1' } } },
    });
    expect(userCalls).toBe(1);
  });

  function countHopNodes(node: PlanDraftNode): {
    hops: number;
    batch: number;
  } {
    let hops = 0;
    let batch = 0;
    const walk = (n: PlanDraftNode) => {
      if (n.kind === 'Fetch' || n.kind === 'BatchFetch') {
        hops++;
        if (n.kind === 'BatchFetch') batch++;
      } else if (n.kind === 'Island' && n.continue) {
        walk(n.continue);
      } else if (n.kind === 'Sequence' || n.kind === 'Parallel') {
        for (const c of n.nodes) walk(c);
      } else if (n.kind === 'Condition') {
        if (n.ifClause) walk(n.ifClause);
        if (n.elseClause) walk(n.elseClause);
      }
    };
    walk(node);
    return { hops, batch };
  }

  it('wave-folds Book||Magazine inventory nodes from separate root branches into one BatchFetch', () => {
    // Two root fields → two Sequences; inventory nodes share a dependsOn wave
    // and subgraph even when they are not Parallel siblings in the raw tree.
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          title: String
        }
        type Query {
          book(id: ID!): Book
        }
      `,
      resolvers: {
        Query: {
          book: (_: unknown, { id }: { id: string }) => ({
            id,
            title: 'B',
          }),
        },
      },
    });
    const magazines = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Magazine {
          id: ID!
          title: String
        }
        type Query {
          magazine(id: ID!): Magazine
        }
      `,
      resolvers: {
        Query: {
          magazine: (_: unknown, { id }: { id: string }) => ({
            id,
            title: 'M',
          }),
        },
      },
    });
    const inventoryCalls = { n: 0 };
    const inventory = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          inStock: Boolean
        }
        type Magazine {
          id: ID!
          inStock: Boolean
        }
        type Query {
          _book(id: ID!): Book
          _magazine(id: ID!): Magazine
        }
      `,
      resolvers: {
        Query: {
          _book: (_: unknown, { id }: { id: string }) => {
            inventoryCalls.n++;
            return { id, inStock: true };
          },
          _magazine: (_: unknown, { id }: { id: string }) => {
            inventoryCalls.n++;
            return { id, inStock: false };
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: books,
          executor: createDefaultExecutor(books),
          batch: true,
        },
        {
          schema: magazines,
          executor: createDefaultExecutor(magazines),
          batch: true,
        },
        {
          schema: inventory,
          executor: createDefaultExecutor(inventory),
          merge: {
            Book: {
              fieldName: '_book',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
            Magazine: {
              fieldName: '_magazine',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
    const document = parse(/* GraphQL */ `
      {
        book(id: "1") {
          id
          title
          inStock
        }
        magazine(id: "2") {
          id
          title
          inStock
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const batches: Array<Extract<PlanDraftNode, { kind: 'BatchFetch' }>> = [];
    walkBatches(planTree(plan), batches);
    const invBatch = batches.find(
      b =>
        b.aliases.some(a => a.entityTypeName === 'Book') &&
        b.aliases.some(a => a.entityTypeName === 'Magazine'),
    );
    expect(invBatch).toBeDefined();
    // Wave fold: one inventory node for both concretes (not 2 separate Fetches).
    const nodes = countHopNodes(planTree(plan));
    // 2 root Fetches + 1 inventory BatchFetch (or covering) — not 2 entity Fetches.
    expect(nodes.hops).toBeLessThanOrEqual(3);
    expect(nodes.batch).toBeGreaterThanOrEqual(1);

    // bySel / lift merge must use full compat (entity+subschema+selection+gate),
    // not selection alone — mergeMultiPathFetches keeps only the first entity type.
    function collectEntityFetches(
      n: PlanDraftNode,
      out: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>>,
    ) {
      if (n.kind === 'Fetch' && n.entityTypeName) out.push(n);
      else if (n.kind === 'BatchFetch') {
        for (const a of n.aliases) {
          out.push({
            kind: 'Fetch',
            subschema: n.subschema,
            entityTypeName: a.entityTypeName,
            selectionSet: a.selectionSet,
            flattenPaths: a.flattenPaths,
          } as any);
        }
      } else if (n.kind === 'Parallel' || n.kind === 'Sequence') {
        for (const c of n.nodes) collectEntityFetches(c, out);
      } else if (n.kind === 'Island' && n.continue) collectEntityFetches(n.continue, out);
      else if (n.kind === 'Condition') {
        if (n.ifClause) collectEntityFetches(n.ifClause, out);
        if (n.elseClause) collectEntityFetches(n.elseClause, out);
      }
    }
    const entityFetches: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>> = [];
    collectEntityFetches(planTree(plan), entityFetches);
    const inStockTypes = new Set(
      entityFetches
        .filter(f => JSON.stringify(f.selectionSet).includes('inStock'))
        .map(f => f.entityTypeName),
    );
    expect(inStockTypes.has('Book')).toBe(true);
    expect(inStockTypes.has('Magazine')).toBe(true);
  });

  it('does not merge lifted same-selection Fetches across same-name subschema clones', () => {
    // Final-plan identity coverage (independent root branches; no post-join
    // Sequence, so liftTrailingInventoryPastParallelJoin is not exercised).
    // Two subschemas both named "inventory" — object identity must keep
    // Book/Magazine nodes from collapsing via name-only identity keys.
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          title: String
        }
        type Query {
          book(id: ID!): Book
        }
      `,
      resolvers: {
        Query: {
          book: () => ({ id: '1', title: 'B' }),
        },
      },
    });
    const magazines = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Magazine {
          id: ID!
          title: String
        }
        type Query {
          magazine(id: ID!): Magazine
        }
      `,
      resolvers: {
        Query: {
          magazine: () => ({ id: '2', title: 'M' }),
        },
      },
    });
    const invBook = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          inStock: Boolean
        }
        type Query {
          _book(id: ID!): Book
        }
      `,
      resolvers: {
        Query: {
          _book: (_: unknown, { id }: { id: string }) => ({ id, inStock: true }),
        },
      },
    });
    const invMag = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Magazine {
          id: ID!
          inStock: Boolean
        }
        type Query {
          _magazine(id: ID!): Magazine
        }
      `,
      resolvers: {
        Query: {
          _magazine: (_: unknown, { id }: { id: string }) => ({ id, inStock: false }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { schema: books, executor: createDefaultExecutor(books), batch: true },
        { schema: magazines, executor: createDefaultExecutor(magazines), batch: true },
        {
          name: 'inventory',
          schema: invBook,
          executor: createDefaultExecutor(invBook),
          merge: {
            Book: {
              fieldName: '_book',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
        {
          name: 'inventory',
          schema: invMag,
          executor: createDefaultExecutor(invMag),
          merge: {
            Magazine: {
              fieldName: '_magazine',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
    const document = parse(/* GraphQL */ `
      {
        book(id: "1") {
          id
          title
          inStock
        }
        magazine(id: "2") {
          id
          title
          inStock
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    function walkFetches(n: PlanDraftNode, out: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>>) {
      if (n.kind === 'Fetch' && n.entityTypeName) out.push(n);
      else if (n.kind === 'BatchFetch') {
        for (const a of n.aliases) {
          out.push({
            kind: 'Fetch',
            subschema: n.subschema,
            entityTypeName: a.entityTypeName,
            selectionSet: a.selectionSet,
          } as any);
        }
      } else if (n.kind === 'Parallel' || n.kind === 'Sequence') {
        for (const c of n.nodes) walkFetches(c, out);
      } else if (n.kind === 'Island' && n.continue) walkFetches(n.continue, out);
    }
    const fetches: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>> = [];
    walkFetches(planTree(plan), fetches);
    const inStock = fetches.filter(f => JSON.stringify(f.selectionSet).includes('inStock'));
    const types = new Set(inStock.map(f => f.entityTypeName));
    expect(types.has('Book')).toBe(true);
    expect(types.has('Magazine')).toBe(true);
    // Same-name clones must remain distinct objects on their Fetches.
    const subschemas = new Set(inStock.map(f => f.subschema));
    expect(subschemas.size).toBeGreaterThanOrEqual(2);
  });

  it('entityBatchKey distinguishes same-name clones with same entity+selection (union-refuse path)', () => {
    // Parallel optimizer batches via entityBatchKey after tryUnion refuses.
    // Name-only identity would merge these into one Fetch (first clone wins);
    // object identity keeps them separate like fetchMergeCompatKey.
    const selectionSet = parseSelectionSet('{ shippingEstimate }');
    const cloneA = {
      name: 'inventory',
      merge: { Product: { fieldName: '_productA' } },
    };
    const cloneB = {
      name: 'inventory',
      merge: { Product: { fieldName: '_productB' } },
    };
    const fetchA = {
      kind: 'Fetch' as const,
      subschema: cloneA as any,
      entityTypeName: 'Product',
      selectionSet,
      flattenPaths: [['topProducts']],
    };
    const fetchB = {
      kind: 'Fetch' as const,
      subschema: cloneB as any,
      entityTypeName: 'Product',
      selectionSet,
      flattenPaths: [['featured']],
    };
    // Same entity type + selection, same graph name — keys must differ.
    expect(entityBatchKey(fetchA)).not.toEqual(entityBatchKey(fetchB));
    // Same Subschema object across paths still batches (multi-path OK).
    const fetchA2 = {
      ...fetchA,
      flattenPaths: [['featured']],
    };
    expect(entityBatchKey(fetchA)).toEqual(entityBatchKey(fetchA2));
  });

  it('optimizer keeps same-type same-name clones after tryUnion refuses', () => {
    // Two named `inventory` Product clones, identical selection + different
    // paths, both with computed @requires so tryUnion refuses
    // (fetchesWithRequires > 1). Name-based seenExact/entityBatchKey would
    // collapse them; object identity keeps both entity Fetches.
    const products = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          weight: Int
          price: Int
        }
        type Query {
          topProducts: [Product]
          featured: [Product]
        }
      `,
      resolvers: {
        Query: {
          topProducts: () => [{ id: '1', weight: 10, price: 100 }],
          featured: () => [{ id: '2', weight: 20, price: 200 }],
        },
      },
    });
    const invA = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          shippingEstimate: Int
        }
        type Query {
          _product(id: ID!): Product
        }
      `,
      resolvers: {
        Query: {
          _product: (_: unknown, { id }: { id: string }) => ({
            id,
            shippingEstimate: 1,
          }),
        },
      },
    });
    const invB = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          shippingEstimate: Int
        }
        type Query {
          _product(id: ID!): Product
        }
      `,
      resolvers: {
        Query: {
          _product: (_: unknown, { id }: { id: string }) => ({
            id,
            shippingEstimate: 2,
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { schema: products, executor: createDefaultExecutor(products), batch: true },
        {
          name: 'inventory',
          schema: invA,
          executor: createDefaultExecutor(invA),
          merge: {
            Product: {
              fieldName: '_product',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
              fields: {
                shippingEstimate: { selectionSet: '{ weight }', computed: true },
              },
            },
          },
          batch: true,
        },
        {
          name: 'inventory',
          schema: invB,
          executor: createDefaultExecutor(invB),
          merge: {
            Product: {
              fieldName: '_product',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
              fields: {
                shippingEstimate: { selectionSet: '{ price }', computed: true },
              },
            },
          },
          batch: true,
        },
      ],
    });
    const stitchingInfo = getStitchingInfo(schema)!;
    const clones = [...stitchingInfo.subschemaMap.values()].filter(s => s.name === 'inventory');
    expect(clones.length).toBe(2);
    const selectionSet = parseSelectionSet('{ shippingEstimate }');
    const parallel: PlanDraftNode = {
      kind: 'Parallel',
      nodes: [
        {
          kind: 'Fetch',
          subschema: clones[0]!,
          entityTypeName: 'Product',
          selectionSet,
          flattenPaths: [['topProducts']],
        },
        {
          kind: 'Fetch',
          subschema: clones[1]!,
          entityTypeName: 'Product',
          selectionSet,
          flattenPaths: [['featured']],
        },
      ],
    };
    const optimized = optimizeQueryPlanForTest(parallel, schema, stitchingInfo);
    function walkEntity(n: PlanDraftNode, out: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>>) {
      if (n.kind === 'Fetch' && n.entityTypeName === 'Product') out.push(n);
      else if (n.kind === 'BatchFetch') {
        for (const a of n.aliases) {
          if (a.entityTypeName === 'Product') {
            out.push({
              kind: 'Fetch',
              subschema: n.subschema,
              entityTypeName: a.entityTypeName,
              selectionSet: a.selectionSet,
              flattenPaths: a.flattenPaths,
            } as any);
          }
        }
      } else if (n.kind === 'Parallel' || n.kind === 'Sequence') {
        for (const c of n.nodes) walkEntity(c, out);
      }
    }
    const entity: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>> = [];
    walkEntity(optimized, entity);
    expect(entity.length).toBe(2);
    expect(new Set(entity.map(f => f.subschema)).size).toBe(2);
  });

  it('keeps the other path when an entity Fetch is absorbed by one merged from two Fetches at the same path', () => {
    const inventory = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          stock: Int
          shelf: String
        }
        type Query {
          _product(id: ID!): Product
        }
      `,
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'inventory',
          schema: inventory,
          executor: createDefaultExecutor(inventory),
          merge: {
            Product: {
              fieldName: '_product',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
    const stitchingInfo = getStitchingInfo(schema)!;
    const [subschema] = stitchingInfo.subschemaMap.values();
    const fetchAt = (
      selectionSet: string,
      ...flattenPaths: string[][]
    ): Extract<PlanDraftNode, { kind: 'Fetch' }> => ({
      kind: 'Fetch',
      subschema: subschema!,
      entityTypeName: 'Product',
      selectionSet: parseSelectionSet(selectionSet),
      flattenPaths,
    });

    const merged = mergeMultiPathFetches([
      fetchAt('{ stock }', ['topProducts']),
      fetchAt('{ stock }', ['topProducts']),
    ]);
    const absorbed = tryAbsorbFetches(
      stitchingInfo,
      merged,
      fetchAt('{ shelf }', ['topProducts'], ['featured']),
      [],
      { schema, stitchingInfo, fragments: {} } as Parameters<typeof tryAbsorbFetches>[4],
    );
    expect(absorbed?.earlier?.flattenPaths).toEqual([['topProducts']]);
    expect(absorbed?.later?.flattenPaths).toEqual([['featured']]);
  });

  it('optimizer keeps otherwise identical entity Fetches with distinct runIf gates', () => {
    // Same Subschema object, same entity, same selection, same path — only
    // runIf differs. seenExact without runIf would drop the second gate.
    const products = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          weight: Int
        }
        type Query {
          topProducts: [Product]
        }
      `,
      resolvers: {
        Query: {
          topProducts: () => [{ id: '1', weight: 10 }],
        },
      },
    });
    const inventory = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          shippingEstimate: Int
        }
        type Query {
          _product(id: ID!): Product
        }
      `,
      resolvers: {
        Query: {
          _product: (_: unknown, { id }: { id: string }) => ({
            id,
            shippingEstimate: 9,
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { schema: products, executor: createDefaultExecutor(products), batch: true },
        {
          name: 'inventory',
          schema: inventory,
          executor: createDefaultExecutor(inventory),
          merge: {
            Product: {
              fieldName: '_product',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
              fields: {
                shippingEstimate: { selectionSet: '{ weight }', computed: true },
              },
            },
          },
          batch: true,
        },
      ],
    });
    const stitchingInfo = getStitchingInfo(schema)!;
    const inv = [...stitchingInfo.subschemaMap.values()].find(s => s.name === 'inventory');
    expect(inv).toBeDefined();
    const selectionSet = parseSelectionSet('{ shippingEstimate }');
    const runIfA: StitchRunIf = [[{ variable: 'a', equals: true }]];
    const runIfB: StitchRunIf = [[{ variable: 'b', equals: true }]];
    const parallel: PlanDraftNode = {
      kind: 'Parallel',
      nodes: [
        {
          kind: 'Fetch',
          subschema: inv!,
          entityTypeName: 'Product',
          selectionSet,
          flattenPaths: [['topProducts']],
          runIf: runIfA,
        },
        {
          kind: 'Fetch',
          subschema: inv!,
          entityTypeName: 'Product',
          selectionSet,
          flattenPaths: [['topProducts']],
          runIf: runIfB,
        },
      ],
    };
    const optimized = optimizeQueryPlanForTest(parallel, schema, stitchingInfo);
    function walkEntity(n: PlanDraftNode, out: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>>) {
      if (n.kind === 'Fetch' && n.entityTypeName === 'Product') out.push(n);
      else if (n.kind === 'Parallel' || n.kind === 'Sequence') {
        for (const c of n.nodes) walkEntity(c, out);
      } else if (n.kind === 'BatchFetch') {
        for (const a of n.aliases) {
          if (a.entityTypeName === 'Product') {
            out.push({
              kind: 'Fetch',
              subschema: n.subschema,
              entityTypeName: a.entityTypeName,
              selectionSet: a.selectionSet,
              flattenPaths: a.flattenPaths,
              runIf: a.runIf ?? n.runIf,
            } as any);
          }
        }
      }
    }
    const entity: Array<Extract<PlanDraftNode, { kind: 'Fetch' }>> = [];
    walkEntity(optimized, entity);
    expect(entity.length).toBe(2);
    const gates = entity.map(f => f.runIf);
    expect(gates[0]).toEqual(runIfA);
    expect(gates[1]).toEqual(runIfB);
    expect(gates[0]).not.toEqual(gates[1]);
  });

  it('executes wave-folded Book||Magazine from separate roots with one inventory round-trip family', async () => {
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          title: String
        }
        type Query {
          book(id: ID!): Book
        }
      `,
      resolvers: {
        Query: {
          book: (_: unknown, { id }: { id: string }) => ({
            id,
            title: 'B',
          }),
        },
      },
    });
    const magazines = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Magazine {
          id: ID!
          title: String
        }
        type Query {
          magazine(id: ID!): Magazine
        }
      `,
      resolvers: {
        Query: {
          magazine: (_: unknown, { id }: { id: string }) => ({
            id,
            title: 'M',
          }),
        },
      },
    });
    const inventoryCalls = { n: 0 };
    const inventory = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          inStock: Boolean
        }
        type Magazine {
          id: ID!
          inStock: Boolean
        }
        type Query {
          _book(id: ID!): Book
          _magazine(id: ID!): Magazine
        }
      `,
      resolvers: {
        Query: {
          _book: (_: unknown, { id }: { id: string }) => {
            inventoryCalls.n++;
            return { id, inStock: true };
          },
          _magazine: (_: unknown, { id }: { id: string }) => {
            inventoryCalls.n++;
            return { id, inStock: false };
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: books,
          executor: createDefaultExecutor(books),
          batch: true,
        },
        {
          schema: magazines,
          executor: createDefaultExecutor(magazines),
          batch: true,
        },
        {
          schema: inventory,
          executor: createDefaultExecutor(inventory),
          merge: {
            Book: {
              fieldName: '_book',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
            Magazine: {
              fieldName: '_magazine',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, {
      document: parse(/* GraphQL */ `
        {
          book(id: "1") {
            id
            title
            inStock
          }
          magazine(id: "2") {
            id
            title
            inStock
          }
        }
      `),
      variables: {},
      context: {},
    });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      book: { id: '1', title: 'B', inStock: true },
      magazine: { id: '2', title: 'M', inStock: false },
    });
    // Merge fieldNames differ → BatchFetch falls back to parallel Fetches, but
    // with batch:true DataLoader still coalesces; either way both resolve.
    expect(inventoryCalls.n).toBeGreaterThanOrEqual(1);
  });

  it('does not absorb entity Fetches that differ only by @include variable ($a vs $b)', () => {
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
        }
        type Query {
          topProducts: [Product]
          featured: Product
        }
      `,
      resolvers: {
        Query: {
          topProducts: () => [{ id: '1' }, { id: '2' }],
          featured: () => ({ id: '1' }),
        },
      },
    });
    const inventory = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          name: String
        }
        type Query {
          product(id: ID!): Product
        }
      `,
      resolvers: {
        Query: {
          product: (_: unknown, { id }: { id: string }) => ({ id, name: `P-${id}` }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: catalog,
          executor: createDefaultExecutor(catalog),
          batch: true,
        },
        {
          schema: inventory,
          executor: createDefaultExecutor(inventory),
          merge: {
            Product: {
              fieldName: 'product',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
    const document = parse(/* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        topProducts {
          id
          name @include(if: $a)
        }
        featured {
          id
          name @include(if: $b)
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    // Entity units: Fetch nodes or BatchFetch aliases (Pass 1 may BatchFetch
    // same-subgraph Product nodes while keeping per-alias selections).
    const units: Array<{ selectionSet: unknown; flattenPaths?: unknown[] }> = [];
    const walk = (n: PlanDraftNode) => {
      if (n.kind === 'Fetch' && n.entityTypeName === 'Product') {
        units.push({ selectionSet: n.selectionSet, flattenPaths: n.flattenPaths });
      } else if (n.kind === 'BatchFetch') {
        for (const a of n.aliases) {
          if (a.entityTypeName === 'Product') {
            units.push({ selectionSet: a.selectionSet, flattenPaths: a.flattenPaths });
          }
        }
      } else if (n.kind === 'Parallel' || n.kind === 'Sequence') {
        for (const c of n.nodes) walk(c);
      } else if (n.kind === 'Island' && n.continue) walk(n.continue);
      else if (n.kind === 'Condition') {
        if (n.ifClause) walk(n.ifClause);
        if (n.elseClause) walk(n.elseClause);
      }
    };
    walk(planTree(plan));
    // Different @include vars → distinct selectionIdentity → must not collapse
    // into one multi-path Fetch (would apply one condition to both roots).
    expect(units.length).toBeGreaterThanOrEqual(2);
    // AST Variable nodes store name "a", not "$a" — walk directives only.
    const includeVars = (sel: any): Set<string> => {
      const out = new Set<string>();
      const visitSel = (node: any) => {
        if (!node) return;
        for (const dir of node.directives ?? []) {
          if (dir.name?.value !== 'include' && dir.name?.value !== 'skip') continue;
          for (const arg of dir.arguments ?? []) {
            if (arg.name?.value === 'if' && arg.value?.kind === 'Variable') {
              out.add(arg.value.name.value);
            }
          }
        }
        if (node.kind === 'SelectionSet') {
          for (const s of node.selections ?? []) visitSel(s);
        } else if (node.selectionSet) {
          visitSel(node.selectionSet);
        }
      };
      visitSel(sel);
      return out;
    };
    const allVars = new Set<string>();
    for (const u of units) {
      for (const v of includeVars(u.selectionSet)) allVars.add(v);
    }
    expect(allVars.has('a')).toBe(true);
    expect(allVars.has('b')).toBe(true);
    for (const u of units) {
      const vars = includeVars(u.selectionSet);
      // One unit must not carry both conditions (leaks $b onto topProducts).
      expect(vars.has('a') && vars.has('b')).toBe(false);
      if ((u.flattenPaths?.length ?? 0) > 1 && vars.size > 0) {
        // Multi-path absorb that still carries a skip/include gate would apply
        // that gate to every root — refuse gated multi-path units here.
        expect(u.flattenPaths!.length).toBe(1);
      }
    }
  });

  it('does not absorb entity Fetches that differ only by fragment-spread @include var', () => {
    const catalog = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
        }
        type Query {
          topProducts: [Product]
          featured: Product
        }
      `,
      resolvers: {
        Query: {
          topProducts: () => [{ id: '1' }],
          featured: () => ({ id: '1' }),
        },
      },
    });
    const inventory = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Product {
          id: ID!
          name: String
        }
        type Query {
          product(id: ID!): Product
        }
      `,
      resolvers: {
        Query: {
          product: (_: unknown, { id }: { id: string }) => ({ id, name: `P-${id}` }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { schema: catalog, executor: createDefaultExecutor(catalog), batch: true },
        {
          schema: inventory,
          executor: createDefaultExecutor(inventory),
          merge: {
            Product: {
              fieldName: 'product',
              selectionSet: '{ id }',
              args: (o: { id: string }) => ({ id: o.id }),
            },
          },
          batch: true,
        },
      ],
    });
    const document = parse(/* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        topProducts {
          id
          ...NameFields @include(if: $a)
        }
        featured {
          id
          ...NameFields @include(if: $b)
        }
      }
      fragment NameFields on Product {
        name
      }
    `);
    const fragments: Record<string, any> = {};
    for (const def of document.definitions) {
      if ((def as any).kind === 'FragmentDefinition') {
        fragments[(def as any).name.value] = def;
      }
    }
    const plan = buildQueryPlan(schema, document.definitions[0] as any, fragments, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const units: Array<{ selectionSet: unknown; flattenPaths?: unknown[] }> = [];
    const walk = (n: PlanDraftNode) => {
      if (n.kind === 'Fetch' && n.entityTypeName === 'Product') {
        units.push({ selectionSet: n.selectionSet, flattenPaths: n.flattenPaths });
      } else if (n.kind === 'BatchFetch') {
        for (const a of n.aliases) {
          if (a.entityTypeName === 'Product') {
            units.push({ selectionSet: a.selectionSet, flattenPaths: a.flattenPaths });
          }
        }
      } else if (n.kind === 'Parallel' || n.kind === 'Sequence') {
        for (const c of n.nodes) walk(c);
      } else if (n.kind === 'Island' && n.continue) walk(n.continue);
      else if (n.kind === 'Condition') {
        if (n.ifClause) walk(n.ifClause);
        if (n.elseClause) walk(n.elseClause);
      }
    };
    walk(planTree(plan));
    expect(units.length).toBeGreaterThanOrEqual(2);
    const includeVars = (sel: any): Set<string> => {
      const out = new Set<string>();
      const visitSel = (node: any) => {
        if (!node) return;
        for (const dir of node.directives ?? []) {
          if (dir.name?.value !== 'include' && dir.name?.value !== 'skip') continue;
          for (const arg of dir.arguments ?? []) {
            if (arg.name?.value === 'if' && arg.value?.kind === 'Variable') {
              out.add(arg.value.name.value);
            }
          }
        }
        if (node.kind === 'SelectionSet') {
          for (const s of node.selections ?? []) visitSel(s);
        } else if (node.selectionSet) {
          visitSel(node.selectionSet);
        }
      };
      visitSel(sel);
      return out;
    };
    const allVars = new Set<string>();
    for (const u of units) {
      for (const v of includeVars(u.selectionSet)) allVars.add(v);
    }
    expect(allVars.has('a')).toBe(true);
    expect(allVars.has('b')).toBe(true);
    for (const u of units) {
      const vars = includeVars(u.selectionSet);
      expect(vars.has('a') && vars.has('b')).toBe(false);
      if ((u.flattenPaths?.length ?? 0) > 1 && vars.size > 0) {
        expect(u.flattenPaths!.length).toBe(1);
      }
    }
  });
});
