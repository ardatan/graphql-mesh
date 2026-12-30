import { parse } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { federationToStitchingSDL, stitchingDirectives } from '@graphql-tools/stitching-directives';
import type { ExecutionRequest } from '@graphql-tools/utils';
import { getBackboneExecutorBySchema, stitchSchemas } from '../../../../src/index.js';

type Ref = Record<string, any>;

function need(value: unknown, name: string) {
  if (value == null) {
    throw new Error(`no ${name}`);
  }
  return value;
}

function gateway() {
  const calls: string[] = [];
  const subschema = (typeDefs: string, resolvers: Ref) => {
    const schema = makeExecutableSchema({
      typeDefs: federationToStitchingSDL(typeDefs),
      resolvers: {
        ...resolvers,
        Query: {
          ...resolvers.Query,
          _entities: (root: unknown, { representations }: { representations: Ref[] }) =>
            representations,
        },
      },
    });
    const execute = createDefaultExecutor(schema);
    return {
      schema,
      // Answer asynchronously, as subgraphs behind a network do.
      executor: async (request: ExecutionRequest) => execute(request),
    };
  };
  const schema = stitchSchemas({
    subschemaConfigTransforms: [stitchingDirectives().stitchingDirectivesTransformer],
    subschemas: [
      subschema(
        `type Post @key(fields: "id") {
          id: ID!
          author: Author @external
          byNovice: Boolean @requires(fields: "author { years }")
          byExpert: Boolean @requires(fields: "byNovice author { years }")
          sold: Int
        }
        type Author @key(fields: "id") { id: ID! years: Int @external }
        type Query { post: Post }`,
        {
          Query: { post: () => ({ id: 'p1' }) },
          Post: {
            sold: () => 7,
            byNovice: (post: Ref) => {
              calls.push('byNovice');
              return (need(post.author?.years, 'years') as number) < 5;
            },
            byExpert: (post: Ref) => {
              calls.push('byExpert');
              need(post.author?.years, 'years');
              return !need(post.byNovice, 'byNovice');
            },
          },
        },
      ),
      subschema(
        `type Post @key(fields: "id") { id: ID! author: Author next: Post }
        type Author @key(fields: "id") { id: ID! }
        type Query { feed: Post }`,
        {
          Query: { feed: () => ({ id: 'p1' }) },
          Post: { author: () => ({ id: 'a1' }), next: () => ({ id: 'p2' }) },
        },
      ),
      subschema(
        `type Author @key(fields: "id") { id: ID! years: Int name: String }
        type Query { author: Author }`,
        {
          Author: {
            years: () => 10,
            name: () => {
              calls.push('name');
              return 'n';
            },
          },
        },
      ),
      subschema(
        `type Post @key(fields: "id") {
          id: ID!
          byNovice: Boolean @external
          copy: Boolean @requires(fields: "byNovice")
        }
        type Query { copy: Boolean }`,
        {
          Post: {
            copy: (post: Ref) => {
              calls.push('copy');
              return need(post.byNovice, 'byNovice');
            },
          },
        },
      ),
    ],
  });
  const executor = getBackboneExecutorBySchema(schema);
  return async (query: string, variables: Record<string, boolean>) => {
    calls.length = 0;
    const result = await executor({ document: parse(query), variables, context: {} });
    return { result: JSON.parse(JSON.stringify(result)), calls: [...calls] };
  };
}

const query = (fields: string) => `query ($a: Boolean!, $b: Boolean!) { ${fields} }`;

describe('@include conditions of fields and their @requires inputs', () => {
  const run = gateway();

  it('fetches an input that a later field of the same subgraph reads', async () => {
    const { result } = await run(query('post { byNovice @include(if: $a) byExpert }'), {
      a: false,
      b: false,
    });
    expect(result).toEqual({ data: { post: { byExpert: true } } });
  });

  it.each(['years', 'years: years'])('fetches the nested input `%s`', async input => {
    const { result } = await run(query(`post { author { ${input} @include(if: $a) } byNovice }`), {
      a: false,
      b: false,
    });
    expect(result).toEqual({ data: { post: { author: {}, byNovice: false } } });
  });

  it.each(['', 'other: byNovice'])(
    'skips a field whose two conditions are both false (sibling: "%s")',
    async sibling => {
      const document = query(
        `post { byNovice @include(if: $a) byNovice @include(if: $b) ${sibling} }`,
      );
      const others = sibling ? ['byNovice'] : [];
      const off = await run(document, { a: false, b: false });
      expect(off.calls).toEqual(others);
      const on = await run(document, { a: false, b: true });
      expect(on.result.data.post.byNovice).toBe(false);
      expect(on.calls).toEqual([...others, 'byNovice']);
    },
  );

  it.each([
    ['post', 'post { FIELDS }'],
    ['feed.next', 'feed { next { FIELDS } }'],
  ])(
    'fetches an input only when it or a field that reads it is needed at %s',
    async (path, shape) => {
      const document = query(
        shape.replace('FIELDS', 'byNovice @include(if: $a) copy @include(if: $b) sold'),
      );
      const at = (result: any) => path.split('.').reduce((value, key) => value[key], result.data);
      const off = await run(document, { a: false, b: false });
      expect(off.calls).toEqual([]);
      expect(at(off.result)).toEqual({ sold: 7 });
      const reader = await run(document, { a: false, b: true });
      expect(reader.result.errors).toBeUndefined();
      expect(at(reader.result)).toEqual({ sold: 7, copy: false });
      const own = await run(document, { a: true, b: false });
      expect(at(own.result)).toEqual({ sold: 7, byNovice: false });
    },
  );

  it.each([
    ['post', 'post { FIELDS }'],
    ['feed.next', 'feed { next { FIELDS } }'],
  ])(
    'keeps the conditions of each parent occurrence on its children at %s',
    async (path, shape) => {
      const at = (result: any) => path.split('.').reduce((value, key) => value[key], result.data);
      const document = query(
        shape.replace(
          'FIELDS',
          'author @include(if: $a) { years } author @include(if: $b) { years name }',
        ),
      );
      const first = await run(document, { a: true, b: false });
      expect(first.calls).toEqual([]);
      expect(at(first.result)).toEqual({ author: { years: 10 } });
      const second = await run(document, { a: false, b: true });
      expect(at(second.result)).toEqual({ author: { years: 10, name: 'n' } });

      const aliases = await run(
        query(shape.replace('FIELDS', 'author @include(if: $a) { years } author { y: years }')),
        { a: false, b: false },
      );
      expect(at(aliases.result)).toEqual({ author: { y: 10 } });

      const input = await run(
        query(
          shape.replace(
            'FIELDS',
            'author @include(if: $a) { years } author @include(if: $b) { name } byNovice',
          ),
        ),
        { a: false, b: false },
      );
      expect(input.calls).toEqual(['byNovice']);
      expect(at(input.result)).toEqual({ byNovice: false });
    },
  );

  it('declares a variable that only a named fragment uses', async () => {
    const { result } = await run(
      `query ($a: Boolean!) { post { author { ...F } } }
      fragment F on Author { ... @include(if: $a) { name } }`,
      { a: true },
    );
    expect(result).toEqual({ data: { post: { author: { name: 'n' } } } });
  });

  it('declares a variable that only a shared fragment chain uses', async () => {
    const chain = Array.from(
      { length: 10 },
      (_, i) => `fragment F${i} on Author { id ...F${i + 1} ...F${i + 1} }`,
    ).join('\n');
    const { result } = await run(
      `query ($a: Boolean!) { post { author { ...F0 } } }
      ${chain}
      fragment F10 on Author { ... @include(if: $a) { name } }`,
      { a: true },
    );
    expect(result).toEqual({ data: { post: { author: { id: 'a1', name: 'n' } } } });
  });
});
