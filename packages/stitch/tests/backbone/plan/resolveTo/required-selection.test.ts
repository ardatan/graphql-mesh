import { parse, print } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { buildQueryPlan, getBackboneExecutorBySchema } from '../../../../src/backbone/index';
import { stitchSchemas } from '../../../../src/stitchSchemas';
import { planTree } from '../../planTree';

async function exec(
  executor: ReturnType<typeof getBackboneExecutorBySchema>,
  request: Parameters<typeof executor>[0],
): Promise<ExecutionResult> {
  return (await executor(request)) as ExecutionResult;
}

describe('resolveTo requiredSelectionSet', () => {
  it('isolates nested requiredSelectionSet arg conflicts under library.books', async () => {
    // partitionSelectionsForSubschema must not merge client profile(lang:"en")
    // with required profile(lang:"tr") { id } by response key alone.
    const seen: Array<{ ids: string[] }> = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID]): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[] }) => {
            seen.push(args);
            return args.ids.map(id => ({ id, name: `A${id}` }));
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
          lang: String
        }
        type Book {
          id: ID!
          authorId: ID!
          profile(lang: String): Profile
        }
        type Library {
          books: [Book]
        }
        type Query {
          library: Library
        }
      `,
      resolvers: {
        Query: {
          library: () => ({
            books: [
              {
                id: '0',
                authorId: 'from-en', // overwritten if wrong profile merges
                profile: null,
              },
            ],
          }),
        },
        Book: {
          profile: (parent: { id: string }, { lang }: { lang?: string }) => ({
            id: lang === 'tr' ? '1' : 'from-en',
            lang: lang ?? '',
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'profile.id',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ profile(lang: "tr") { id } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        library {
          books {
            profile(lang: "en") {
              id
            }
            author {
              id
              name
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBy(c, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const libraryFetch = findBy(
      planTree(plan),
      n => n.kind === 'FetchNode' && n.rootField?.name?.value === 'library',
    );
    expect(libraryFetch).toBeTruthy();
    const printed = print(libraryFetch.selectionSet ?? libraryFetch.rootField?.selectionSet);
    expect(printed).toMatch(/profile\s*\(\s*lang:\s*"en"\s*\)/);
    expect(printed).toMatch(/__mesh_rss_profile\s*:\s*profile\s*\(\s*lang:\s*"tr"\s*\)/);

    const authorBatch = findBy(
      planTree(plan),
      n => n.kind === 'BatchFetchNode' && n.resolveToBatch?.responseKey === 'author',
    );
    expect(authorBatch.resolveToBatch.keyField).toBe('__mesh_rss_profile.id');

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    // Author join must use the Turkish profile id ("1"), not the English one.
    expect(seen).toEqual([{ ids: ['1'] }]);
    expect(result.data).toEqual({
      library: {
        books: [
          {
            profile: { id: 'from-en' },
            author: { id: '1', name: 'A1' },
          },
        ],
      },
    });
  });

  it('isolates requiredSelectionSet when client profile is independently gated', async () => {
    // Two gated profile(lang:"en") wraps drop the plain key from availableNames;
    // required profile(lang:"tr") must still isolate under __mesh_rss_*.
    const seen: Array<{ ids: string[] }> = [];
    const profileLangCalls: Array<string | undefined> = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID]): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[] }) => {
            seen.push(args);
            return args.ids.map(id => ({ id, name: `A${id}` }));
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
          lang: String
        }
        type Book {
          id: ID!
          authorId: ID!
          profile(lang: String): Profile
        }
        type Library {
          books: [Book]
        }
        type Query {
          library: Library
        }
      `,
      resolvers: {
        Query: {
          library: () => ({
            books: [
              {
                id: '0',
                authorId: 'from-en',
                profile: null,
              },
            ],
          }),
        },
        Book: {
          profile: (_parent: { id: string }, { lang }: { lang?: string }) => {
            profileLangCalls.push(lang);
            return {
              id: lang === 'tr' ? '1' : 'from-en',
              lang: lang ?? '',
            };
          },
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'profile.id',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ profile(lang: "tr") { id } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        library {
          books {
            profile(lang: "en") @include(if: $a) {
              id
            }
            profile(lang: "en") @include(if: $b) {
              id
            }
            author {
              id
              name
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBy(c, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const libraryFetch = findBy(
      planTree(plan),
      n => n.kind === 'FetchNode' && n.rootField?.name?.value === 'library',
    );
    expect(libraryFetch).toBeTruthy();
    const printed = print(libraryFetch.selectionSet ?? libraryFetch.rootField?.selectionSet);
    expect(printed).toMatch(/@include\(if:\s*\$a\)/);
    expect(printed).toMatch(/@include\(if:\s*\$b\)/);
    expect(printed).toMatch(/__mesh_rss_profile\s*:\s*profile\s*\(\s*lang:\s*"tr"\s*\)/);
    // Turkish dep must not also appear under the plain `profile` key.
    expect([...printed.matchAll(/profile\s*\(\s*lang:\s*"tr"\s*\)/g)]).toHaveLength(1);
    expect(printed).toContain('__mesh_rss_profile: profile(lang: "tr")');

    const authorBatch = findBy(
      planTree(plan),
      n => n.kind === 'BatchFetchNode' && n.resolveToBatch?.responseKey === 'author',
    );
    expect(authorBatch.resolveToBatch.keyField).toBe('__mesh_rss_profile.id');

    const executor = getBackboneExecutorBySchema(schema);
    const either = await exec(executor, {
      document,
      variables: { a: true, b: false },
      context: {},
    });
    expect(either.errors).toBeUndefined();
    expect(seen).toEqual([{ ids: ['1'] }]);
    expect(either.data).toEqual({
      library: {
        books: [
          {
            profile: { id: 'from-en' },
            author: { id: '1', name: 'A1' },
          },
        ],
      },
    });

    seen.length = 0;
    profileLangCalls.length = 0;
    const neither = await exec(executor, {
      document,
      variables: { a: false, b: false },
      context: {},
    });
    expect(neither.errors).toBeUndefined();
    expect(seen).toEqual([{ ids: ['1'] }]);
    // Both gates false must not fetch English profile — only the Turkish
    // requiredSelectionSet dependency may run Book.profile.
    expect(profileLangCalls).toEqual(['tr']);
    expect(neither.data).toEqual({
      library: {
        books: [
          {
            author: { id: '1', name: 'A1' },
          },
        ],
      },
    });
  });

  it('keeps a third independently gated profile after two wraps', async () => {
    // $a+$b wraps must not drop a later $c occurrence with the same fieldNodeKey.
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID]): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[] }) =>
            args.ids.map(id => ({ id, name: `A${id}` })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
          lang: String
        }
        type Book {
          id: ID!
          authorId: ID!
          profile(lang: String): Profile
        }
        type Library {
          books: [Book]
        }
        type Query {
          library: Library
        }
      `,
      resolvers: {
        Query: {
          library: () => ({
            books: [{ id: '0', authorId: 'from-en', profile: null }],
          }),
        },
        Book: {
          profile: (_parent: { id: string }, { lang }: { lang?: string }) => ({
            id: lang === 'tr' ? '1' : 'from-en',
            lang: lang ?? '',
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'profile.id',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ profile(lang: "tr") { id } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!, $c: Boolean!) {
        library {
          books {
            profile(lang: "en") @include(if: $a) {
              id
            }
            profile(lang: "en") @include(if: $b) {
              id
            }
            profile(lang: "en") @include(if: $c) {
              id
            }
            author {
              id
              name
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const child of n.nodes) {
          const f = findBy(child, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const libraryFetch = findBy(
      planTree(plan),
      n => n.kind === 'FetchNode' && n.rootField?.name?.value === 'library',
    );
    const printed = print(libraryFetch.selectionSet ?? libraryFetch.rootField?.selectionSet);
    expect(printed).toMatch(/@include\(if:\s*\$a\)/);
    expect(printed).toMatch(/@include\(if:\s*\$b\)/);
    expect(printed).toMatch(/@include\(if:\s*\$c\)/);

    const executor = getBackboneExecutorBySchema(schema);
    const onlyC = await exec(executor, {
      document,
      variables: { a: false, b: false, c: true },
      context: {},
    });
    expect(onlyC.errors).toBeUndefined();
    expect(onlyC.data).toEqual({
      library: {
        books: [
          {
            profile: { id: 'from-en' },
            author: { id: '1', name: 'A1' },
          },
        ],
      },
    });
  });

  it('does not merge into a nested field with a different gate', async () => {
    // Book@$a { profile@$b { id } } must not absorb profile@$a { lang } —
    // when $a && !$b, lang must still be fetched.
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID]): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[] }) =>
            args.ids.map(id => ({ id, name: `A${id}` })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
          lang: String
        }
        type Book {
          id: ID!
          authorId: ID!
          profile(lang: String): Profile
        }
        type Library {
          books: [Book]
        }
        type Query {
          library: Library
        }
      `,
      resolvers: {
        Query: {
          library: () => ({
            books: [{ id: '0', authorId: 'from-en', profile: null }],
          }),
        },
        Book: {
          profile: (_parent: { id: string }, { lang }: { lang?: string }) => ({
            id: lang === 'tr' ? '1' : 'from-en',
            lang: lang ?? 'en',
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'profile.id',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ profile(lang: "tr") { id } }',
          },
        ],
      },
    };
    const document = parse(
      /* GraphQL */ `
        query ($a: Boolean!, $b: Boolean!) {
          library {
            books {
              ... on Book @include(if: $a) {
                profile(lang: "en") @include(if: $b) {
                  id
                }
              }
              profile(lang: "en") @include(if: $a) {
                lang
              }
              author {
                id
                name
              }
            }
          }
        }
      `,
      { noLocation: true },
    );
    const executor = getBackboneExecutorBySchema(schema);
    const aOnly = await exec(executor, {
      document,
      variables: { a: true, b: false },
      context: {},
    });
    expect(aOnly.errors).toBeUndefined();
    expect(aOnly.data).toEqual({
      library: {
        books: [
          {
            profile: { lang: 'en' },
            author: { id: '1', name: 'A1' },
          },
        ],
      },
    });
  });

  it('merges child selections into a matching gated wrap', async () => {
    // Same gate + field identity with different children must merge into the
    // existing wrap (`{ id }` then `{ lang }`), not drop lang.
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID]): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[] }) =>
            args.ids.map(id => ({ id, name: `A${id}` })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
          lang: String
        }
        type Book {
          id: ID!
          authorId: ID!
          profile(lang: String): Profile
        }
        type Library {
          books: [Book]
        }
        type Query {
          library: Library
        }
      `,
      resolvers: {
        Query: {
          library: () => ({
            books: [{ id: '0', authorId: 'from-en', profile: null }],
          }),
        },
        Book: {
          profile: (_parent: { id: string }, { lang }: { lang?: string }) => ({
            id: lang === 'tr' ? '1' : 'from-en',
            lang: lang ?? 'en',
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'profile.id',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ profile(lang: "tr") { id } }',
          },
        ],
      },
    };
    const document = parse(
      /* GraphQL */ `
        query ($a: Boolean!, $b: Boolean!) {
          library {
            books {
              profile(lang: "en") @include(if: $a) {
                id
              }
              profile(lang: "en") @include(if: $b) {
                id
              }
              profile(lang: "en") @include(if: $a) {
                lang
              }
              author {
                id
                name
              }
            }
          }
        }
      `,
      { noLocation: true },
    );
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const child of n.nodes) {
          const f = findBy(child, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const libraryFetch = findBy(
      planTree(plan),
      n => n.kind === 'FetchNode' && n.rootField?.name?.value === 'library',
    );
    const printed = print(libraryFetch.selectionSet ?? libraryFetch.rootField?.selectionSet);
    expect(printed).toMatch(/@include\(if:\s*\$a\)[\s\S]*\bid\b[\s\S]*\blang\b/);

    const executor = getBackboneExecutorBySchema(schema);
    const onlyA = await exec(executor, {
      document,
      variables: { a: true, b: false },
      context: {},
    });
    expect(onlyA.errors).toBeUndefined();
    expect(onlyA.data).toEqual({
      library: {
        books: [
          {
            profile: { id: 'from-en', lang: 'en' },
            author: { id: '1', name: 'A1' },
          },
        ],
      },
    });
  });

  it('keeps an ungated profile after independently gated wraps', async () => {
    // Gated wraps for $a/$b must not drop a later ungated occurrence — both
    // false should still fetch the ungated child selections.
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID]): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[] }) =>
            args.ids.map(id => ({ id, name: `A${id}` })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
          lang: String
        }
        type Book {
          id: ID!
          authorId: ID!
          profile(lang: String): Profile
        }
        type Library {
          books: [Book]
        }
        type Query {
          library: Library
        }
      `,
      resolvers: {
        Query: {
          library: () => ({
            books: [{ id: '0', authorId: 'from-en', profile: null }],
          }),
        },
        Book: {
          profile: (_parent: { id: string }, { lang }: { lang?: string }) => ({
            id: lang === 'tr' ? '1' : 'from-en',
            lang: lang ?? 'en',
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'profile.id',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ profile(lang: "tr") { id } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      query ($a: Boolean!, $b: Boolean!) {
        library {
          books {
            profile(lang: "en") @include(if: $a) {
              id
            }
            profile(lang: "en") @include(if: $b) {
              id
            }
            profile(lang: "en") {
              lang
            }
            author {
              id
              name
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const child of n.nodes) {
          const f = findBy(child, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const libraryFetch = findBy(
      planTree(plan),
      n => n.kind === 'FetchNode' && n.rootField?.name?.value === 'library',
    );
    const printed = print(libraryFetch.selectionSet ?? libraryFetch.rootField?.selectionSet);
    expect(printed).toMatch(/@include\(if:\s*\$a\)/);
    expect(printed).toMatch(/@include\(if:\s*\$b\)/);
    expect(printed).toMatch(/profile\s*\(\s*lang:\s*"en"\s*\)\s*\{\s*(?:__typename\s*)?lang\s*\}/);

    const executor = getBackboneExecutorBySchema(schema);
    const bothFalse = await exec(executor, {
      document,
      variables: { a: false, b: false },
      context: {},
    });
    expect(bothFalse.errors).toBeUndefined();
    expect(bothFalse.data).toEqual({
      library: {
        books: [
          {
            profile: { lang: 'en' },
            author: { id: '1', name: 'A1' },
          },
        ],
      },
    });
  });

  it('isolates requiredSelectionSet when author appears before client profile', async () => {
    // Reverse visit order: author deps insert profile(lang:"tr") first; later
    // client profile(lang:"en") must not merge by response key into Turkish args.
    const seen: Array<{ ids: string[] }> = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID]): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[] }) => {
            seen.push(args);
            return args.ids.map(id => ({ id, name: `A${id}` }));
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
          lang: String
        }
        type Book {
          id: ID!
          authorId: ID!
          profile(lang: String): Profile
        }
        type Library {
          books: [Book]
        }
        type Query {
          library: Library
        }
      `,
      resolvers: {
        Query: {
          library: () => ({
            books: [
              {
                id: '0',
                authorId: 'from-en',
                profile: null,
              },
            ],
          }),
        },
        Book: {
          profile: (_parent: { id: string }, { lang }: { lang?: string }) => ({
            id: lang === 'tr' ? '1' : 'from-en',
            lang: lang ?? '',
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'profile.id',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ profile(lang: "tr") { id } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        library {
          books {
            author {
              id
              name
            }
            profile(lang: "en") {
              id
            }
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBy(c, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const libraryFetch = findBy(
      planTree(plan),
      n => n.kind === 'FetchNode' && n.rootField?.name?.value === 'library',
    );
    expect(libraryFetch).toBeTruthy();
    const printed = print(libraryFetch.selectionSet ?? libraryFetch.rootField?.selectionSet);
    expect(printed).toMatch(/profile\s*\(\s*lang:\s*"en"\s*\)/);
    expect(printed).toMatch(/__mesh_rss_profile\s*:\s*profile\s*\(\s*lang:\s*"tr"\s*\)/);

    const authorBatch = findBy(
      planTree(plan),
      n => n.kind === 'BatchFetchNode' && n.resolveToBatch?.responseKey === 'author',
    );
    expect(authorBatch.resolveToBatch.keyField).toBe('__mesh_rss_profile.id');

    const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(seen).toEqual([{ ids: ['1'] }]);
    expect(result.data).toEqual({
      library: {
        books: [
          {
            author: { id: '1', name: 'A1' },
            profile: { id: 'from-en' },
          },
        ],
      },
    });
  });

  it('does not leak inferred resolveTo deps into shared stitchingInfo.fieldNodesByField', () => {
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String
        }
        type Query {
          authors(ids: [ID]): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, { ids }: { ids: string[] }) =>
            ids.map(id => ({ id, name: `A${id}` })),
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          authorId: ID!
        }
        type Query {
          books: [Book]
          viewer: Book
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', authorId: '1' }],
          viewer: () => ({ id: 'v', authorId: '1' }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'authorId',
            keysArg: 'ids',
            valueKeyField: 'id',
          },
        ],
      },
    };
    const stitchingInfo = (schema.extensions as any).stitchingInfo;
    const before = JSON.stringify(stitchingInfo.fieldNodesByField?.Book?.author ?? null);

    buildQueryPlan(
      schema,
      parse(`{ books { author { id } } }`).definitions[0] as any,
      {},
      undefined,
    );
    const afterAuthorPlan = JSON.stringify(stitchingInfo.fieldNodesByField?.Book?.author ?? null);
    expect(afterAuthorPlan).toBe(before);

    // Later plan that does not select author must not inherit Book.author → authorId.
    const viewerPlan = buildQueryPlan(
      schema,
      parse(`{ viewer { id } }`).definitions[0] as any,
      {},
      undefined,
    );
    const printed = print(
      (planTree(viewerPlan) as any).selectionSet ??
        (planTree(viewerPlan) as any).rootField?.selectionSet ??
        parse('{ viewer { id } }').definitions[0],
    );
    expect(printed).not.toMatch(/authorId/);
  });

  it('remaps JSONSelection sourceArgs through requiredSelectionSet aliases', async () => {
    const seen: Array<{ id: string }> = [];
    const authors = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          author(id: ID): Author
        }
      `,
      resolvers: {
        Query: {
          author: (_: unknown, args: { id: string }) => {
            seen.push(args);
            return { id: args.id, name: `A${args.id}` };
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
        }
        type Book {
          id: ID!
          profile(lang: String): Profile
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0' }],
        },
        Book: {
          profile: (_: unknown, { lang }: { lang?: string }) => ({
            id: lang === 'tr' ? '1' : 'from-en',
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'authors', schema: authors, executor: createDefaultExecutor(authors) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
        },
      },
    });
    const field = (schema.getType('Book') as any).getFields().author;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'authors',
            sourceTypeName: 'Query',
            sourceFieldName: 'author',
            sourceArgs: 'id: $this.profile.id',
            requiredSelectionSet: '{ profile(lang: "tr") { id } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          profile(lang: "en") {
            id
          }
          author {
            id
            name
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    const findBy = (n: any, pred: (x: any) => boolean): any => {
      if (!n) return null;
      if (pred(n)) return n;
      if (n.continue) {
        const c = findBy(n.continue, pred);
        if (c) return c;
      }
      if (n.nodes) {
        for (const c of n.nodes) {
          const f = findBy(c, pred);
          if (f) return f;
        }
      }
      return null;
    };
    const authorFetch = findBy(
      planTree(plan),
      n => n.kind === 'FetchNode' && n.resolveToWrite?.responseKey === 'author',
    );
    expect(authorFetch.resolveToWrite.sourceArgsJsonSelection).toMatch(
      /\$this\.__mesh_rss_profile\.id/,
    );
    expect(authorFetch.resolveToWrite.argsFromParent).toEqual({
      id: '__mesh_rss_profile.id',
    });

    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(seen).toEqual([{ id: '1' }]);
    expect(result.data).toEqual({
      books: [
        {
          profile: { id: 'from-en' },
          author: { id: '1', name: 'A1' },
        },
      ],
    });
  });

  it('keeps every owner child when isolating a shared profile dependency', async () => {
    // author needs profile { id }, editor needs profile { editorId } with the
    // same args. Isolating against client profile(lang:"en") must alias a
    // merged __mesh_rss_profile that still carries editorId for the editor node.
    const authorsSeen: Array<{ ids: string[] }> = [];
    const editorsSeen: Array<{ ids: string[] }> = [];
    const people = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Editor {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID]): [Author]
          editors(ids: [ID]): [Editor]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[] }) => {
            authorsSeen.push(args);
            return args.ids.map(id => ({ id, name: `A${id}` }));
          },
          editors: (_: unknown, args: { ids: string[] }) => {
            editorsSeen.push(args);
            return args.ids.map(id => ({ id, name: `E${id}` }));
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
          editorId: ID!
          lang: String
        }
        type Book {
          id: ID!
          profile(lang: String): Profile
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', profile: null }],
        },
        Book: {
          profile: (_: unknown, { lang }: { lang?: string }) => ({
            id: lang === 'tr' ? '1' : 'from-en',
            editorId: lang === 'tr' ? '2' : 'from-en-ed',
            lang: lang ?? 'en',
          }),
        },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        { name: 'people', schema: people, executor: createDefaultExecutor(people) },
        { name: 'books', schema: books, executor: createDefaultExecutor(books) },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
          editor: Editor
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
          editor: () => null,
        },
      },
    });
    const bookFields = (schema.getType('Book') as any).getFields();
    bookFields.author.extensions = {
      ...bookFields.author.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'people',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'profile.id',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ profile(lang: "tr") { id } }',
          },
        ],
      },
    };
    bookFields.editor.extensions = {
      ...bookFields.editor.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'people',
            sourceTypeName: 'Query',
            sourceFieldName: 'editors',
            keyField: 'profile.editorId',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ profile(lang: "tr") { editorId } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          profile(lang: "en") {
            id
          }
          author {
            id
            name
          }
          editor {
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(authorsSeen).toEqual([{ ids: ['1'] }]);
    expect(editorsSeen).toEqual([{ ids: ['2'] }]);
    expect(result.data).toEqual({
      books: [
        {
          profile: { id: 'from-en' },
          author: { id: '1', name: 'A1' },
          editor: { id: '2', name: 'E2' },
        },
      ],
    });
  });

  it('does not restore foreign profile children onto the books subgraph fetch', async () => {
    // author needs profile { id }; extra owner also lists foreignChild which
    // only exists on another subgraph. Isolating against client profile(en)
    // must keep id on the aliased books fetch and must not send foreignChild.
    const authorsSeen: Array<{ ids: string[] }> = [];
    const booksQueries: string[] = [];
    const people = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Author {
          id: ID!
          name: String!
        }
        type Query {
          authors(ids: [ID]): [Author]
        }
      `,
      resolvers: {
        Query: {
          authors: (_: unknown, args: { ids: string[] }) => {
            authorsSeen.push(args);
            return args.ids.map(id => ({ id, name: `A${id}` }));
          },
        },
      },
    });
    const books = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
          lang: String
        }
        type Book {
          id: ID!
          profile(lang: String): Profile
        }
        type Query {
          books: [Book]
        }
      `,
      resolvers: {
        Query: {
          books: () => [{ id: '0', profile: null }],
        },
        Book: {
          profile: (_: unknown, { lang }: { lang?: string }) => ({
            id: lang === 'tr' ? '1' : 'from-en',
            lang: lang ?? 'en',
          }),
        },
      },
    });
    const extras = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Profile {
          id: ID!
          foreignChild: String
        }
        type Book {
          id: ID!
          profile(lang: String): Profile
          extra: String
        }
        type Query {
          bookById(id: ID!): Book
        }
      `,
      resolvers: {
        Query: {
          bookById: (_: unknown, { id }: { id: string }) => ({
            id,
            profile: null,
            extra: 'x',
          }),
        },
        Book: {
          profile: () => ({ id: '1', foreignChild: 'foreign' }),
        },
      },
    });
    const booksExecutor = createDefaultExecutor(books);
    const schema = stitchSchemas({
      subschemas: [
        { name: 'people', schema: people, executor: createDefaultExecutor(people) },
        {
          name: 'books',
          schema: books,
          executor: (request: ExecutionRequest) => {
            booksQueries.push(print(request.document));
            return booksExecutor(request);
          },
        },
        {
          name: 'extras',
          schema: extras,
          executor: createDefaultExecutor(extras),
          merge: {
            Book: {
              selectionSet: '{ id }',
              fieldName: 'bookById',
              key: ({ id }: { id: string }) => id,
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
      ],
      typeDefs: /* GraphQL */ `
        extend type Book {
          author: Author
          spacer: Author
        }
      `,
      resolvers: {
        Book: {
          author: () => null,
          spacer: () => null,
        },
      },
    });
    const bookFields = (schema.getType('Book') as any).getFields();
    bookFields.author.extensions = {
      ...bookFields.author.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'people',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'profile.id',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ profile(lang: "tr") { id } }',
          },
        ],
      },
    };
    // Second owner shares the same profile(lang:"tr") identity but also
    // requires foreignChild (extras-only) — isolation must not put that child
    // on the books subgraph aliased fetch.
    bookFields.spacer.extensions = {
      ...bookFields.spacer.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'people',
            sourceTypeName: 'Query',
            sourceFieldName: 'authors',
            keyField: 'profile.id',
            keysArg: 'ids',
            valueKeyField: 'id',
            requiredSelectionSet: '{ profile(lang: "tr") { id foreignChild } }',
          },
        ],
      },
    };
    const document = parse(/* GraphQL */ `
      {
        books {
          profile(lang: "en") {
            id
          }
          author {
            id
            name
          }
          spacer {
            id
            name
          }
        }
      }
    `);
    const executor = getBackboneExecutorBySchema(schema);
    const result = await exec(executor, { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(authorsSeen).toEqual([{ ids: ['1'] }, { ids: ['1'] }]);
    expect(result.data).toEqual({
      books: [
        {
          profile: { id: 'from-en' },
          author: { id: '1', name: 'A1' },
          spacer: { id: '1', name: 'A1' },
        },
      ],
    });
    const joined = booksQueries.join('\n');
    expect(joined).toMatch(/__mesh_rss_profile\s*:\s*profile\s*\(\s*lang:\s*"tr"\s*\)/);
    expect(joined).not.toMatch(/foreignChild/);
  });
});
