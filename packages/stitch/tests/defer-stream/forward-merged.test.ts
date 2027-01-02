import { setTimeout } from 'timers/promises';
import { parse, print, visit } from 'graphql';
import _ from 'lodash';
import { executorFromSchema, normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { isAsyncIterable, type ExecutionResult, type Executor } from '@graphql-tools/utils';
import { handleMaybePromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { stitchSchemas } from '../../src/index.js';

interface Part {
  id: string;
  name: string;
  tags: string[] | null;
  linked: string[];
}

const parts: Record<string, Part> = {
  1: { id: '1', name: 'Bolt', tags: ['steel', 'small', 'new'], linked: ['2', '3'] },
  2: { id: '2', name: 'Nut', tags: ['brass'], linked: ['1'] },
  3: { id: '3', name: 'Gear', tags: null, linked: [] },
};

const partsSchema = makeExecutableSchema({
  typeDefs: /* GraphQL */ `
    type Part {
      id: ID!
      name: String
      # Reads a field that the client did not select
      label: String
      weight: Int
      broken: String
      tags: [String]
      linked: [Part]
      nothing: Part
      box: Box
    }
    type Box {
      size: Int
      content: Part
    }
    type Query {
      part(id: ID!): Part
      parts: [Part]
      partsByIds(ids: [ID!]!): [Part]
      partById(id: ID!): Part
    }
    type Mutation {
      touch(id: ID!): Part
    }
  `,
  resolvers: {
    Query: {
      part: (_root, { id }) => parts[id],
      parts: () => Object.values(parts),
      partsByIds: (_root, { ids }) => ids.map((id: string) => parts[id]),
      partById: (_root, { id }) => parts[id],
    },
    Mutation: { touch: (_root, { id }) => parts[id] },
    Part: {
      label: (part: Part) => `${part.name}!`,
      weight: (part: Part) => setTimeout(10, Number(part.id) * 100),
      broken: async () => {
        await setTimeout(10);
        throw new Error('broken in parts');
      },
      linked: async function* (part: Part) {
        for (const id of part.linked) {
          await setTimeout(10);
          yield parts[id];
        }
      },
      nothing: () => null,
      box: (part: Part) => part,
    },
    Box: {
      size: (part: Part) => setTimeout(10, Number(part.id)),
      content: (part: Part) => part,
    },
  },
});

const pricesSchema = makeExecutableSchema({
  typeDefs: /* GraphQL */ `
    type Part {
      id: ID!
      sku: String
      price: Int
      unpriced: String
      offers: [Int]
    }
    type Query {
      pricesByIds(ids: [ID!]!): [Part]
      priceById(id: ID!): Part
    }
  `,
  resolvers: {
    Query: {
      priceById: (_root, { id }) => ({ id, sku: `sku-${id}`, price: Number(id) * 10 }),
      pricesByIds: (_root, { ids }) =>
        ids.map((id: string) => ({ id, sku: `sku-${id}`, price: Number(id) * 10 })),
    },
    Part: {
      offers: () => [1, 2, 3],
      unpriced: () => {
        throw new Error('broken in prices');
      },
    },
  },
});

const stockSchema = makeExecutableSchema({
  typeDefs: /* GraphQL */ `
    type Part {
      sku: String
      stock: Int
    }
    type Query {
      stockBySkus(skus: [String!]!): [Part]
    }
  `,
  resolvers: {
    Query: {
      stockBySkus: (_root, { skus }) =>
        skus.map((sku: string) => ({ sku, stock: Number(sku.slice(4)) })),
    },
  },
});

interface GatewayOptions {
  mergeParts?: boolean;
  /** Cancel the response of the first subschema after its first payload. */
  cancelParts?: boolean;
  /** Use the schemas as they are, without an `executor` or `defer: true`. */
  local?: boolean;
  /** Load entities one by one with `args`, and forward `@defer` to both subschemas. */
  single?: boolean;
}

async function* cancelAfterFirstPayload(result: AsyncIterable<ExecutionResult>) {
  for await (const payload of result) {
    yield payload;
    throw Object.assign(new Error('cancelled'), { name: 'AbortError' });
  }
}

function createGateway({
  mergeParts = true,
  cancelParts = false,
  local = false,
  single = false,
}: GatewayOptions = {}) {
  const requests = { parts: [] as string[], prices: [] as string[], stock: [] as string[] };
  const createExecutor = (name: keyof typeof requests, schema: typeof partsSchema): Executor => {
    const executor = executorFromSchema(schema);
    return (request): MaybePromise<any> => {
      requests[name].push(print(request.document));
      return handleMaybePromise(
        () => executor(request),
        result =>
          cancelParts && name === 'parts' && isAsyncIterable(result)
            ? cancelAfterFirstPayload(result as AsyncIterable<ExecutionResult>)
            : result,
      );
    };
  };
  const mergePart = (key: 'id' | 'sku', fieldName: string) => ({
    Part: {
      selectionSet: `{ ${key} }`,
      fieldName,
      key: (part: Record<string, string>) => part[key],
      argsFromKeys: (keys: readonly string[]) => ({ [`${key}s`]: keys }),
    },
  });
  const mergeOne = (fieldName: string) => ({
    Part: {
      selectionSet: '{ id }',
      fieldName,
      args: ({ id }: { id: string }) => ({ id }),
    },
  });
  const schema = stitchSchemas({
    subschemas: [
      {
        schema: partsSchema,
        ...(local ? {} : { defer: true, executor: createExecutor('parts', partsSchema) }),
        merge: single
          ? mergeOne('partById')
          : mergeParts
            ? mergePart('id', 'partsByIds')
            : undefined,
      },
      {
        schema: pricesSchema,
        executor: local ? undefined : createExecutor('prices', pricesSchema),
        defer: single || undefined,
        merge: single ? mergeOne('priceById') : mergePart('id', 'pricesByIds'),
      },
      {
        schema: stockSchema,
        executor: local ? undefined : createExecutor('stock', stockSchema),
        merge: mergePart('sku', 'stockBySkus'),
      },
    ],
  });
  return { schema, requests };
}

type Gateway = ReturnType<typeof createGateway>;

async function execute({ schema }: Gateway, query: string) {
  const result = await normalizedExecutor({ schema, document: parse(query), contextValue: {} });
  const payloads: ExecutionResult[] = isAsyncIterable(result) ? [] : [result as ExecutionResult];
  if (isAsyncIterable(result)) {
    for await (const payload of result as AsyncIterable<ExecutionResult>) {
      payloads.push(JSON.parse(JSON.stringify(payload)));
    }
  }
  const data = _.cloneDeep(payloads[0]!.data);
  const errors = [...(payloads[0]!.errors ?? [])];
  for (const { incremental = [] } of payloads) {
    for (const { data: patch, items, path = [], errors: patchErrors = [] } of incremental) {
      errors.push(...patchErrors);
      if (patch) {
        _.merge(path.length ? _.get(data, path) : data, patch);
      }
      for (const [offset, item] of items?.entries() ?? []) {
        _.set(data, [...path.slice(0, -1), Number(path.at(-1)) + offset], item);
      }
    }
  }
  return {
    payloads,
    result: {
      data: JSON.parse(JSON.stringify(data)),
      errors: errors
        .map(({ message, path }) => `${path?.join('.')}: ${message}`)
        .sort((a, b) => a.localeCompare(b)),
    },
  };
}

function withoutDirectives(query: string) {
  return print(visit(parse(query), { Directive: () => null }));
}

async function expectSameResultWithoutDirectives(query: string, options?: GatewayOptions) {
  const gateway = createGateway(options);
  const { result, payloads } = await execute(gateway, query);
  const { result: expected } = await execute(createGateway(options), withoutDirectives(query));
  expect(result).toEqual(expected);
  return { payloads, requests: gateway.requests };
}

describe('forwarded @defer with fields of another subschema', () => {
  it('loads the other field by key and still defers the slow field', async () => {
    const { payloads, requests } = await expectSameResultWithoutDirectives(
      '{ part(id: 1) { id ... @defer { weight price } } }',
    );
    expect(payloads[0]).toEqual({ data: { part: { id: '1' } }, hasNext: true });
    expect(requests.parts).toHaveLength(1);
    expect(requests.parts[0]).toMatch(/@defer \{\s+weight/);
    expect(requests.prices).toHaveLength(1);
  });

  it.each([
    ['only fields of the other subschema', '{ part(id: 1) { name ... @defer { price } } }'],
    ['nothing selected beside the fragment', '{ part(id: 1) { ... @defer { weight price } } }'],
    ['aliases', '{ part(id: 1) { name ... @defer { w: weight p: price } } }'],
    [
      'a named fragment',
      '{ part(id: 1) { name ...F @defer } } fragment F on Part { weight price }',
    ],
    ['two fragments', '{ part(id: 1) { name ... @defer { weight } ... @defer { price } } }'],
    ['the root', '{ ... @defer { part(id: 1) { name ... @defer { weight price } } } }'],
    ['a list', '{ parts { name ... @defer { weight price } } }'],
    ['a list in the fragment', '{ part(id: 1) { name ... @defer { linked { name price } } } }'],
    [
      'a list with its own fragment',
      '{ parts { name ... @defer { linked { name ... @defer { weight price } } } } }',
    ],
    [
      'a nested object of a type that is not merged',
      '{ part(id: 1) { name ... @defer { box { size content { weight price } } } } }',
    ],
    [
      'an object that starts outside the fragment',
      '{ part(id: 1) { box { size } ... @defer { box { content { name price } } } } }',
    ],
    [
      'several levels',
      `{
        part(id: 1) {
          name
          ... @defer {
            weight
            box {
              content {
                name
                ... @defer { price box { content { id ... @defer { sku weight } } } }
              }
            }
          }
        }
      }`,
    ],
    ['a key that needs another key', '{ part(id: 1) { name ... @defer { weight stock } } }'],
    ['a null parent', '{ part(id: 9) { name ... @defer { weight price } } }'],
    [
      'a null object in the fragment',
      '{ part(id: 1) { id ... @defer { nothing { price } price } } }',
    ],
    ['an error of this subschema', '{ part(id: 1) { name ... @defer { broken price } } }'],
    [
      'an error of the other subschema',
      '{ part(id: 1) { name ... @defer { weight unpriced price } } }',
    ],
    ['a mutation', 'mutation { touch(id: 1) { name ... @defer { weight price } } }'],
  ])('%s', async (_name, query) => {
    const { requests } = await expectSameResultWithoutDirectives(query);
    // Everything of the first subschema comes from the forwarded request.
    expect(requests.parts).toHaveLength(1);
  });

  it('keeps the parent for a resolver that reads it, without a key for the type', async () => {
    const { requests } = await expectSameResultWithoutDirectives(
      '{ part(id: 1) { id ... @defer { label price } } }',
      { mergeParts: false },
    );
    expect(requests.parts).toHaveLength(1);
    expect(requests.prices).toHaveLength(1);
  });

  it('does not send a request to another subschema when all fields are forwarded', async () => {
    const { requests } = await expectSameResultWithoutDirectives(
      '{ part(id: 1) { name ... @defer { weight box { size } } } }',
    );
    expect(requests).toMatchObject({ parts: [expect.any(String)], prices: [], stock: [] });
  });

  it('does not request the fields again when the response is cancelled', async () => {
    const gateway = createGateway({ cancelParts: true });
    const { result } = await execute(gateway, '{ part(id: 1) { id ... @defer { weight } } }');
    expect(result).toEqual({ data: { part: { id: '1', weight: null } }, errors: [] });
    expect(gateway.requests.parts).toHaveLength(1);
  });
});

describe('forwarded @stream inside forwarded @defer', () => {
  it.each([
    ['initial items', '{ part(id: 1) { id ... @defer { tags @stream(initialCount: 1) } } }'],
    ['no initial items', '{ part(id: 1) { id ... @defer { tags @stream } } }'],
    [
      'more initial items than the list has',
      '{ part(id: 1) { id ... @defer { tags @stream(initialCount: 9) } } }',
    ],
    ['an alias', '{ part(id: 1) { id ... @defer { t: tags @stream(initialCount: 1) } } }'],
    ['a null list', '{ part(id: 3) { id ... @defer { tags @stream(initialCount: 1) } } }'],
    ['an empty list', '{ part(id: 3) { id ... @defer { linked @stream { name } } } }'],
    ['a list of each item', '{ parts { id ... @defer { tags @stream(initialCount: 1) } } }'],
    [
      'slow items',
      '{ part(id: 1) { id ... @defer { linked @stream(initialCount: 1) { name weight } } } }',
    ],
    [
      'a field of another subschema beside the list',
      '{ part(id: 1) { id ... @defer { price tags @stream(initialCount: 1) } } }',
    ],
    [
      'a fragment in the items',
      '{ part(id: 1) { id ... @defer { linked @stream { name ... @defer { weight } } } } }',
    ],
  ])('%s', async (_name, query) => {
    const { requests } = await expectSameResultWithoutDirectives(query);
    expect(requests.parts).toHaveLength(1);
  });

  it('delivers the first items before the slow ones', async () => {
    const { payloads } = await expectSameResultWithoutDirectives(
      '{ part(id: 1) { id ... @defer { linked @stream(initialCount: 1) { name } } } }',
    );
    const patches = payloads.flatMap(({ incremental = [] }) => incremental);
    expect(patches.map(({ data, items }) => data ?? items)).toEqual([
      { linked: [{ name: 'Nut' }] },
      [{ name: 'Gear' }],
    ]);
  });
});

describe('nested directives in a list that is streamed from the root', () => {
  it.each([
    ['@defer', '{ parts @stream(initialCount: 1) { ... @defer { name } } }'],
    ['@defer beside the key', '{ parts @stream(initialCount: 1) { id ... @defer { weight } } }'],
    [
      '@defer with a field of another subschema',
      '{ parts @stream(initialCount: 1) { ... @defer { name price } } }',
    ],
    ['@stream', '{ parts @stream(initialCount: 1) { id linked @stream { name } } }'],
  ])('%s', async (_name, query) => {
    await expectSameResultWithoutDirectives(query);
  });

  it.each([false, true])('keeps the data of deeper nesting (single merges: %s)', async single => {
    await expectSameResultWithoutDirectives(
      '{ parts @stream { id ... @defer { linked @stream { name ... @defer { weight price } } } } }',
      { single },
    );
  });

  it('does not defer in the subgraph when the type has no key', async () => {
    const { requests } = await expectSameResultWithoutDirectives(
      '{ parts @stream(initialCount: 1) { id ... @defer { name weight } } }',
      { mergeParts: false },
    );
    expect(requests.parts).toEqual([expect.stringContaining('@stream')]);
    expect(requests.parts[0]).not.toContain('@defer');
  });
});

describe('local schemas in a gateway with type merging', () => {
  describe.each([true, false])('with a key for the type: %s', mergeParts => {
    it.each([
      ['a local field', '{ part(id: 1) { id ... @defer { label } } }'],
      ['fields of both subschemas', '{ part(id: 1) { id ... @defer { label price } } }'],
      ['no key beside the fragment', '{ part(id: 1) { name ... @defer { label price } } }'],
      ['nothing beside the fragment', '{ part(id: 1) { ... @defer { label price } } }'],
      ['a list', '{ parts { id ... @defer { label price } } }'],
      ['a nested object', '{ part(id: 1) { id ... @defer { box { content { label price } } } } }'],
      ['a key that needs another key', '{ part(id: 1) { name ... @defer { label stock } } }'],
      ['@stream in the fragment', '{ part(id: 1) { id ... @defer { tags @stream price } } }'],
      ['a mutation', 'mutation { touch(id: 1) { id ... @defer { label price } } }'],
    ])('%s', async (_name, query) => {
      await expectSameResultWithoutDirectives(query, { mergeParts, local: true });
    });

    it('does not wait for a slow field', async () => {
      const { payloads } = await expectSameResultWithoutDirectives(
        '{ part(id: 1) { id ... @defer { weight price } } }',
        { mergeParts, local: true },
      );
      expect(payloads[0]).toEqual({ data: { part: { id: '1' } }, hasNext: true });
    });
  });
});

describe('@stream on a list that is loaded by key', () => {
  it.each([
    '{ part(id: 1) { name offers @stream(initialCount: 1) } }',
    '{ part(id: 1) { name ... @defer { offers @stream(initialCount: 1) } } }',
  ])('%s', async query => {
    const { requests } = await expectSameResultWithoutDirectives(query, { single: true });
    expect(requests.prices).toHaveLength(1);
    expect(requests.prices[0]).not.toMatch(/offers @stream/);
  });
});
