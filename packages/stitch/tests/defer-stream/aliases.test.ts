import { parse } from 'graphql';
import _ from 'lodash';
import { annotateExternalObject, defaultMergedResolver } from '@graphql-tools/delegate';
import { normalizedExecutor } from '@graphql-tools/executor';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { isAsyncIterable, type ExecutionResult } from '@graphql-tools/utils';
import { RenameObjectFields } from '@graphql-tools/wrap';
import { stitchSchemas } from '../../src/index.js';
import { collectIncremental, mergeIncrementalResults } from './helpers.js';

describe('deferred field whose name is another field alias', () => {
  it('ignores an alias claim from an inactive interface fragment', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Node {
          child: Child
        }
        type A implements Node {
          child: Child
        }
        type B implements Node {
          child: Child
        }
        type Child {
          kind: String
          title: String
        }
        type Query {
          node: Node
        }
      `,
      resolvers: {
        Node: { __resolveType: value => value.__typename ?? 'A' },
      },
    });
    // Field-name keys, with no response key `x`, so the resolver has to use
    // the field-name fallback. A stitched subgraph that already returns `x`
    // would never reach that check.
    const child = annotateExternalObject(
      { title: 'T', kind: 'K' },
      [],
      schema,
      Object.create(null),
    );
    const node = annotateExternalObject(
      { __typename: 'A', child },
      [],
      schema,
      Object.create(null),
    );
    const result = await normalizedExecutor({
      schema,
      document: parse(
        '{ node { ... on A { child { x: title } } ... on B { child { title: kind x: title } } } }',
      ),
      rootValue: { node },
      fieldResolver: defaultMergedResolver,
    });
    expect(result).toEqual({ data: { node: { child: { x: 'T' } } } });
  });

  it('reads a deferred alias when another deferred fragment has no nested patches', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          kind: String
          title: String
        }
      `,
    });
    const book = annotateExternalObject({ kind: 'K', title: 'T' }, [], schema, Object.create(null));
    const result = await normalizedExecutor({
      schema,
      document: parse('{ book { ... @defer { y: kind } ... @defer { x: title } } }'),
      rootValue: { book },
      fieldResolver: defaultMergedResolver,
    });
    const { values } = await collectIncremental(result);
    expect(mergeIncrementalResults(values)).toEqual({ data: { book: { y: 'K', x: 'T' } } });
  });

  it('reads an aliased leaf on a deep interface without repeating ancestor walks', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          nodes: [Node]
        }
        interface Node {
          id: ID
          child: Node
        }
        type A implements Node {
          id: ID
          child: Node
        }
        type B implements Node {
          id: ID
          child: Node
        }
      `,
      resolvers: {
        Node: { __resolveType: () => 'A' },
      },
    });
    const depth = 16;
    function nest(): any {
      let node: any = annotateExternalObject(
        { __typename: 'A', id: 'leaf' },
        [],
        schema,
        Object.create(null),
      );
      for (let i = 0; i < depth; i++) {
        node = annotateExternalObject(
          { __typename: 'A', id: `n${i}`, child: node },
          [],
          schema,
          Object.create(null),
        );
      }
      return node;
    }
    const parts = ['nodes {'];
    for (let i = 0; i < depth; i++) {
      parts.push(`n${i}: child {`);
    }
    // An unaliased leaf returns before the parent walk. The alias forces the
    // field-name fallback, which is the path that used to branch per ancestor type.
    parts.push('leafId: id');
    parts.push('}'.repeat(depth + 1));
    const started = Date.now();
    const result = await normalizedExecutor({
      schema,
      document: parse(`{ ${parts.join(' ')} }`),
      rootValue: { nodes: [nest(), nest(), nest(), nest()] },
      fieldResolver: defaultMergedResolver,
    });
    const elapsed = Date.now() - started;
    let leaf: any = (result as any).data.nodes[0];
    for (let i = 0; i < depth; i++) {
      leaf = leaf[`n${i}`];
    }
    expect(leaf).toEqual({ leafId: 'leaf' });
    expect((result as any).data.nodes).toHaveLength(4);
    expect(elapsed).toBeLessThan(2000);
  });

  it('does not use an inner runtime type for an outer field with the same name', async () => {
    const schema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          node: Node
        }
        interface Node {
          child: Node
          kind: String
          title: String
        }
        type A implements Node {
          child: Node
          kind: String
          title: String
        }
        type B implements Node {
          child: Node
          kind: String
          title: String
        }
      `,
      resolvers: {
        Node: { __resolveType: value => value.__typename ?? 'A' },
      },
    });
    const leaf = annotateExternalObject(
      { __typename: 'B', title: 'K', kind: 'K' },
      [],
      schema,
      Object.create(null),
    );
    const outer = annotateExternalObject(
      { __typename: 'A', child: leaf },
      [],
      schema,
      Object.create(null),
    );
    const node = annotateExternalObject(
      { __typename: 'A', child: outer },
      [],
      schema,
      Object.create(null),
    );
    const result = await normalizedExecutor({
      schema,
      document: parse(
        '{ node { child { ... on A { child { title: kind x: title } } ... on B { child { x: title } } } } }',
      ),
      rootValue: { node },
      fieldResolver: defaultMergedResolver,
    });
    expect(result).toEqual({
      data: { node: { child: { child: { title: 'K', x: null } } } },
    });
  });

  const schema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        book: Book
        books: [Book]
        bookById(id: ID!): Book
      }
      type Book {
        id: ID!
        kind: String
        title: String
        stock: Int
        tag(n: Int, m: Int): String
        author: Author
      }
      type Author {
        id: ID!
        name: String
        title: String
      }
    `,
    resolvers: {
      Query: {
        book: () => ({ id: 'b1' }),
        books: () => [{ id: 'b1' }, { id: 'b2' }],
        bookById: (_, { id }) => ({ id }),
      },
      Book: {
        id: book => book.id,
        kind: book => `kind-${book.id}`,
        title: book => `title-${book.id}`,
        stock: () => 7,
        tag: (_, { n, m }) => `t${n ?? 0}${m == null ? '' : `-${m}`}`,
        author: book => ({ id: `a-${book.id}` }),
      },
      Author: {
        id: author => author.id,
        name: author => `name-${author.id}`,
        title: author => `title-${author.id}`,
      },
    },
  });
  const gatewaySchema = stitchSchemas({
    subschemas: [schema],
  });

  async function execute(query: string) {
    const result = await normalizedExecutor({
      schema: gatewaySchema,
      document: parse(query),
    });
    if (!isAsyncIterable(result)) {
      return result as ExecutionResult;
    }
    const { values } = await collectIncremental(result);
    return mergeIncrementalResults(values);
  }

  it('returns the deferred field value when a sibling alias reuses that field name', async () => {
    await expect(execute('{ book { id title: kind ... @defer { x: title } } }')).resolves.toEqual({
      data: { book: { id: 'b1', title: 'kind-b1', x: 'title-b1' } },
    });
  });

  it('returns the same value without the alias and without @defer', async () => {
    await expect(execute('{ book { id kind ... @defer { title } } }')).resolves.toEqual({
      data: { book: { id: 'b1', kind: 'kind-b1', title: 'title-b1' } },
    });
    await expect(execute('{ book { id title: kind x: title } }')).resolves.toEqual({
      data: { book: { id: 'b1', title: 'kind-b1', x: 'title-b1' } },
    });
    await expect(execute('{ book { id kind title } }')).resolves.toEqual({
      data: { book: { id: 'b1', kind: 'kind-b1', title: 'title-b1' } },
    });
  });

  it('keeps nested, list, and streamed deferred aliases apart', async () => {
    await expect(
      execute('{ book { author { id title: name ... @defer { x: title } } } }'),
    ).resolves.toEqual({
      data: { book: { author: { id: 'a-b1', title: 'name-a-b1', x: 'title-a-b1' } } },
    });
    await expect(execute('{ books { id title: kind ... @defer { x: title } } }')).resolves.toEqual({
      data: {
        books: [
          { id: 'b1', title: 'kind-b1', x: 'title-b1' },
          { id: 'b2', title: 'kind-b2', x: 'title-b2' },
        ],
      },
    });
    await expect(
      execute('{ books @stream(initialCount: 1) { id title: kind ... @defer { x: title } } }'),
    ).resolves.toEqual({
      data: {
        books: [
          { id: 'b1', title: 'kind-b1', x: 'title-b1' },
          { id: 'b2', title: 'kind-b2', x: 'title-b2' },
        ],
      },
    });
  });

  it('keeps a deferred alias apart on a list of an interface', async () => {
    const iface = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        interface Node {
          id: ID!
        }
        type Book implements Node {
          id: ID!
          kind: String
          title: String
        }
        type Query {
          node: Node
          nodes: [Node]
          shelf: Shelf
        }
        type Shelf {
          node: Node
        }
      `,
      resolvers: {
        Query: {
          node: () => ({ id: 'b1', kind: 'K', title: 'T' }),
          nodes: () => [{ id: 'b1', kind: 'K', title: 'T' }],
          shelf: () => ({ node: { id: 'b1', kind: 'K', title: 'T' } }),
        },
        Node: {
          __resolveType: () => 'Book',
        },
      },
    });
    const gateway = stitchSchemas({ subschemas: [iface] });
    async function read(query: string) {
      const result = await normalizedExecutor({ schema: gateway, document: parse(query) });
      if (!isAsyncIterable(result)) {
        return result as ExecutionResult;
      }
      const { values } = await collectIncremental(result);
      return mergeIncrementalResults(values);
    }
    await expect(
      read('{ node { id ... on Book { title: kind ... @defer { x: title } } } }'),
    ).resolves.toEqual({ data: { node: { id: 'b1', title: 'K', x: 'T' } } });
    await expect(
      read('{ nodes { id ... on Book { title: kind ... @defer { x: title } } } }'),
    ).resolves.toEqual({ data: { nodes: [{ id: 'b1', title: 'K', x: 'T' }] } });
    await expect(
      read('{ shelf { node { id ... on Book { title: kind ... @defer { x: title } } } } }'),
    ).resolves.toEqual({ data: { shelf: { node: { id: 'b1', title: 'K', x: 'T' } } } });
  });

  it('does not read a deferred field from an alias of a different type', async () => {
    await expect(execute('{ book { stock: id ... @defer { x: stock } } }')).resolves.toEqual({
      data: { book: { stock: 'b1', x: 7 } },
    });
  });

  it('returns the deferred field for its own arguments', async () => {
    await expect(
      execute('{ book { id tag(n: 1) ... @defer { other: tag(n: 2) } } }'),
    ).resolves.toEqual({
      data: { book: { id: 'b1', tag: 't1', other: 't2' } },
    });
    await expect(execute('{ book { id tag ... @defer { other: tag(n: 2) } } }')).resolves.toEqual({
      data: { book: { id: 'b1', tag: 't0', other: 't2' } },
    });
    await expect(execute('{ book { id tag(n: 1) ... @defer { other: tag } } }')).resolves.toEqual({
      data: { book: { id: 'b1', tag: 't1', other: 't0' } },
    });
    await expect(
      execute('{ book { id tag(n: 1, m: 2) ... @defer { other: tag(m: 2, n: 1) } } }'),
    ).resolves.toEqual({
      data: { book: { id: 'b1', tag: 't1-2', other: 't1-2' } },
    });

    const merged = stitchSchemas({
      subschemas: [
        {
          schema,
          merge: {
            Book: {
              selectionSet: '{ id }',
              fieldName: 'bookById',
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: merged,
      document: parse('{ book { id tag(n: 1) ... @defer { other: tag(n: 2) } } }'),
    });
    const { values } = await collectIncremental(result);
    expect(mergeIncrementalResults(values)).toEqual({
      data: { book: { id: 'b1', tag: 't1', other: 't2' } },
    });
  });

  it('keeps a renamed deferred field apart from an alias of that new name', async () => {
    const renamed = stitchSchemas({
      subschemas: [
        {
          schema,
          transforms: [
            new RenameObjectFields((typeName, fieldName) =>
              typeName === 'Book' && fieldName === 'title' ? 'label' : fieldName,
            ),
          ],
        },
      ],
    });
    const result = await normalizedExecutor({
      schema: renamed,
      document: parse('{ book { id label: kind ... @defer { x: label } } }'),
    });
    const { values } = await collectIncremental(result);
    expect(mergeIncrementalResults(values)).toEqual({
      data: { book: { id: 'b1', label: 'kind-b1', x: 'title-b1' } },
    });
  });

  it('keeps a deferred alias apart when the parent is also selected normally', async () => {
    const bookSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          id: ID!
          kind: String
          title: String
        }
      `,
      resolvers: {
        Query: { book: () => ({ id: 'b1' }) },
        Book: { kind: () => 'K', title: () => 'T' },
      },
    });
    const gateway = stitchSchemas({ subschemas: [bookSchema] });
    const result = await normalizedExecutor({
      schema: gateway,
      document: parse(
        '{ book { id } ... @defer { book { title: kind ... @defer { x: title } } } }',
      ),
    });
    const { values } = await collectIncremental(result as AsyncIterable<any>);
    expect(mergeIncrementalResults(values)).toEqual({
      data: { book: { id: 'b1', title: 'K', x: 'T' } },
    });
  });

  it('reads the field name when two variables coerce to the same argument', async () => {
    const bookSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          tag(n: Int): String
        }
      `,
    });
    const book = annotateExternalObject({ tag: 't1' }, [], bookSchema, Object.create(null));
    const same = await normalizedExecutor({
      schema: bookSchema,
      document: parse('query ($a: Int, $b: Int) { book { tag(n: $a) other: tag(n: $b) } }'),
      variableValues: { a: 1, b: 1 },
      rootValue: { book },
      fieldResolver: defaultMergedResolver,
    });
    expect(same).toEqual({ data: { book: { tag: 't1', other: 't1' } } });
    const different = await normalizedExecutor({
      schema: bookSchema,
      document: parse('query ($a: Int, $b: Int) { book { tag(n: $a) other: tag(n: $b) } }'),
      variableValues: { a: 1, b: 2 },
      rootValue: { book },
      fieldResolver: defaultMergedResolver,
    });
    expect(different).toEqual({ data: { book: { tag: 't1', other: null } } });
  });

  it('reads the field name when an omitted argument uses the schema default', async () => {
    const bookSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          book: Book
        }
        type Book {
          tag(n: Int = 1): String
        }
      `,
    });
    const book = annotateExternalObject({ tag: 't1' }, [], bookSchema, Object.create(null));
    const result = await normalizedExecutor({
      schema: bookSchema,
      document: parse('{ book { tag other: tag(n: 1) } }'),
      rootValue: { book },
      fieldResolver: defaultMergedResolver,
    });
    expect(result).toEqual({ data: { book: { tag: 't1', other: 't1' } } });
  });

  it('still resolves an aliased field from plain data keyed by the field name', async () => {
    const local = stitchSchemas({
      subschemas: [schema],
      resolvers: {
        Query: {
          book: () => ({ id: 'b1', kind: 'KIND', title: 'TITLE' }),
        },
      },
    });
    const result = await normalizedExecutor({
      schema: local,
      document: parse('{ book { shown: title } }'),
    });
    expect(result).toEqual({ data: { book: { shown: 'TITLE' } } });
  });
});
