import { createDefaultExecutor, type StitchingInfo } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { parseSelectionSet } from '@graphql-tools/utils';
import {
  collapseSameSubschemaEntityFetchesForTest,
  expandBatchFetchForTest,
  type QueryPlanBuildNode,
} from '../../src/backbone/index';
import { stitchSchemas } from '../../src/stitchSchemas';

describe('BatchFetch dependencies meta through expand + same-subschema collapse', () => {
  function stitchingInfoWithContext(): {
    stitchingInfo: StitchingInfo;
    subschema: StitchingInfo['subschemaMap'] extends Map<infer K, infer V> ? V : never;
  } {
    const subgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Book {
          id: ID!
          title: String
        }
        type Magazine {
          id: ID!
          issue: String
        }
        type Item {
          id: ID!
          label(code: String): String
        }
        type Shelf {
          id: ID!
          currency: String
          book: Book
          magazine: Magazine
          item: Item
        }
        type Query {
          shelves: [Shelf]
          bookById(id: ID!): Book
          magazineById(id: ID!): Magazine
          itemById(id: ID!): Item
        }
      `,
      resolvers: {
        Query: {
          shelves: () => [],
          bookById: () => null,
          magazineById: () => null,
          itemById: () => null,
        },
        Item: { label: () => 'x' },
      },
    });
    const schema = stitchSchemas({
      subschemas: [
        {
          schema: subgraph,
          executor: createDefaultExecutor(subgraph),
          merge: {
            Book: {
              selectionSet: '{ id }',
              fieldName: 'bookById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: { title: { selectionSet: '{ id }', computed: true } },
            },
            Magazine: {
              selectionSet: '{ id }',
              fieldName: 'magazineById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: { issue: { selectionSet: '{ id }', computed: true } },
            },
            Item: {
              selectionSet: '{ id }',
              fieldName: 'itemById',
              key: ({ id }: { id: string }) => id,
              argsFromKeys: (ids: readonly string[]) => ({ id: ids[0] }),
              fields: {
                label: {
                  selectionSet: '{ id }',
                  computed: true,
                  contextArguments: [
                    {
                      context: 'shelfContext',
                      name: 'code',
                      type: 'String',
                      selection: '{ currency }',
                    },
                  ],
                },
              },
            },
          },
        },
      ],
      contextProviders: { shelfContext: ['Shelf'] },
    });
    const stitchingInfo = (schema.extensions as { stitchingInfo: StitchingInfo }).stitchingInfo;
    const subschema = [...stitchingInfo.subschemaMap.values()][0]!;
    return { stitchingInfo, subschema };
  }

  it('re-expand keeps per-alias completesIds and dependsOn (no positional drop)', () => {
    const { subschema } = stitchingInfoWithContext();
    const batch: Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }> = {
      kind: 'BatchFetchNode',
      id: 'bookL',
      // Node-level union has more IDs than aliases — positional mapping would
      // assign bookR to Magazine and drop magazine.
      completesIds: ['bookL', 'bookR', 'magazine'],
      dependsOn: ['provider'],
      subschema,
      aliases: [
        {
          alias: '_e0',
          entityTypeName: 'Book',
          selectionSet: parseSelectionSet('{ title }'),
          flattenPaths: [
            ['shelves', 'book'],
            ['moreShelves', 'book'],
          ],
          completesIds: ['bookL', 'bookR'],
        },
        {
          alias: '_e1',
          entityTypeName: 'Magazine',
          selectionSet: parseSelectionSet('{ issue }'),
          flattenPaths: [['shelves', 'magazine']],
          completesIds: ['magazine'],
        },
      ],
    };

    const expanded = expandBatchFetchForTest(batch);
    expect(expanded).toHaveLength(2);

    const book = expanded.find(f => f.entityTypeName === 'Book')!;
    const magazine = expanded.find(f => f.entityTypeName === 'Magazine')!;
    expect(book.completesIds).toEqual(['bookL', 'bookR']);
    expect(book.id).toBe('bookL');
    expect(book.dependsOn).toEqual(['provider']);
    expect(magazine.completesIds).toEqual(['magazine']);
    expect(magazine.id).toBe('magazine');
    expect(magazine.dependsOn).toEqual(['provider']);
  });

  it('expand ordinary BatchFetch then coalesce beside contextual keeps IDs and dependsOn', () => {
    const { stitchingInfo, subschema } = stitchingInfoWithContext();
    const bookTitle = parseSelectionSet('{ title }');
    const magazineIssue = parseSelectionSet('{ issue }');
    const itemLabel = parseSelectionSet('{ label }');

    // Ordinary BatchFetch with two same-type Book aliases (not yet coalesced) plus
    // Magazine. Expand first, then collapse with contextual Item so same-type
    // coalesce + mixed Parallel run in one path.
    const ordinaryBatch: Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }> = {
      kind: 'BatchFetchNode',
      id: 'bookL',
      completesIds: ['bookL', 'bookR', 'magazine'],
      dependsOn: ['provider'],
      subschema,
      aliases: [
        {
          alias: '_e0',
          entityTypeName: 'Book',
          selectionSet: bookTitle,
          flattenPaths: [['shelves', 'book']],
          completesIds: ['bookL'],
        },
        {
          alias: '_e1',
          entityTypeName: 'Book',
          selectionSet: bookTitle,
          flattenPaths: [['moreShelves', 'book']],
          completesIds: ['bookR'],
        },
        {
          alias: '_e2',
          entityTypeName: 'Magazine',
          selectionSet: magazineIssue,
          flattenPaths: [['shelves', 'magazine']],
          completesIds: ['magazine'],
        },
      ],
    };

    const expanded = expandBatchFetchForTest(ordinaryBatch);
    expect(expanded).toHaveLength(3);
    expect(expanded.map(f => f.id).sort()).toEqual(['bookL', 'bookR', 'magazine']);
    expect(expanded.every(f => f.dependsOn?.[0] === 'provider')).toBe(true);

    const collapsed = collapseSameSubschemaEntityFetchesForTest(stitchingInfo, [
      ...(expanded as Array<
        Extract<QueryPlanBuildNode, { kind: 'FetchNode' }> & { entityTypeName: string }
      >),
      {
        kind: 'FetchNode',
        id: 'item',
        completesIds: ['item'],
        dependsOn: ['provider'],
        subschema,
        entityTypeName: 'Item',
        selectionSet: itemLabel,
        flattenPaths: [['shelves', 'item']],
        contextArguments: [
          {
            fieldName: 'label',
            argName: 'code',
            variableName: '__context_0',
            type: 'String',
            parentDepth: 1,
            providerTypeNames: ['Shelf'],
            selectionPath: [{ Key: 'currency' }],
          },
        ],
      },
    ]);

    expect(collapsed.kind).toBe('Parallel');
    if (collapsed.kind !== 'Parallel') {
      return;
    }
    const ordinary = collapsed.nodes.find(n => n.kind === 'BatchFetchNode');
    const contextual = collapsed.nodes.find(
      n => n.kind === 'FetchNode' && n.contextArguments?.length,
    );
    expect(ordinary).toBeDefined();
    expect(contextual).toBeDefined();
    if (ordinary?.kind !== 'BatchFetchNode' || contextual?.kind !== 'FetchNode') {
      return;
    }

    expect(ordinary.dependsOn).toEqual(['provider']);
    expect(new Set(ordinary.completesIds)).toEqual(new Set(['bookL', 'bookR', 'magazine']));

    const bookAlias = ordinary.aliases.find(a => a.entityTypeName === 'Book')!;
    const magazineAlias = ordinary.aliases.find(a => a.entityTypeName === 'Magazine')!;
    expect(bookAlias).toBeDefined();
    expect(magazineAlias).toBeDefined();
    // Same-type coalesce of the two expanded Book nodes.
    expect(new Set(bookAlias.completesIds)).toEqual(new Set(['bookL', 'bookR']));
    expect(magazineAlias.completesIds).toEqual(['magazine']);
    const bookPaths = bookAlias.flattenPaths ?? [];
    expect(bookPaths.some(p => p[0] === 'shelves')).toBe(true);
    expect(bookPaths.some(p => p[0] === 'moreShelves')).toBe(true);

    expect(contextual.id).toBe('item');
    expect(contextual.completesIds).toEqual(['item']);
    expect(contextual.dependsOn).toEqual(['provider']);
  });

  it('same-subschema collapse stamps per-alias IDs on ordinary BatchFetch beside contextual', () => {
    const { stitchingInfo, subschema } = stitchingInfoWithContext();
    const bookTitle = parseSelectionSet('{ title }');
    const magazineIssue = parseSelectionSet('{ issue }');
    const itemLabel = parseSelectionSet('{ label }');

    // Dual-root Book already coalesced into one Fetch with two completesIds,
    // plus Magazine and contextual Item — the late-fold mixed shape.
    const collapsed = collapseSameSubschemaEntityFetchesForTest(stitchingInfo, [
      {
        kind: 'FetchNode',
        id: 'bookL',
        completesIds: ['bookL', 'bookR'],
        dependsOn: ['provider'],
        subschema,
        entityTypeName: 'Book',
        selectionSet: bookTitle,
        flattenPaths: [
          ['shelves', 'book'],
          ['moreShelves', 'book'],
        ],
      },
      {
        kind: 'FetchNode',
        id: 'magazine',
        completesIds: ['magazine'],
        dependsOn: ['provider'],
        subschema,
        entityTypeName: 'Magazine',
        selectionSet: magazineIssue,
        flattenPaths: [['shelves', 'magazine']],
      },
      {
        kind: 'FetchNode',
        id: 'item',
        completesIds: ['item'],
        dependsOn: ['provider'],
        subschema,
        entityTypeName: 'Item',
        selectionSet: itemLabel,
        flattenPaths: [['shelves', 'item']],
        contextArguments: [
          {
            fieldName: 'label',
            argName: 'code',
            variableName: '__context_0',
            type: 'String',
            parentDepth: 1,
            providerTypeNames: ['Shelf'],
            selectionPath: [{ Key: 'currency' }],
          },
        ],
      },
    ]);

    expect(collapsed.kind).toBe('Parallel');
    if (collapsed.kind !== 'Parallel') {
      return;
    }
    const ordinary = collapsed.nodes.find(n => n.kind === 'BatchFetchNode');
    const contextual = collapsed.nodes.find(
      n => n.kind === 'FetchNode' && n.contextArguments?.length,
    );
    expect(ordinary).toBeDefined();
    expect(contextual).toBeDefined();
    if (ordinary?.kind !== 'BatchFetchNode' || contextual?.kind !== 'FetchNode') {
      return;
    }

    expect(ordinary.dependsOn).toEqual(['provider']);
    expect(new Set(ordinary.completesIds)).toEqual(new Set(['bookL', 'bookR', 'magazine']));

    const bookAlias = ordinary.aliases.find(a => a.entityTypeName === 'Book')!;
    const magazineAlias = ordinary.aliases.find(a => a.entityTypeName === 'Magazine')!;
    expect(bookAlias.completesIds).toEqual(['bookL', 'bookR']);
    expect(magazineAlias.completesIds).toEqual(['magazine']);

    // Re-expand must restore the original ID sets (the regression CR asked for).
    const reexpanded = expandBatchFetchForTest(ordinary);
    expect(reexpanded.find(f => f.entityTypeName === 'Book')!.completesIds).toEqual([
      'bookL',
      'bookR',
    ]);
    expect(reexpanded.find(f => f.entityTypeName === 'Magazine')!.completesIds).toEqual([
      'magazine',
    ]);
    expect(reexpanded.every(f => f.dependsOn?.[0] === 'provider')).toBe(true);

    expect(contextual.id).toBe('item');
    expect(contextual.completesIds).toEqual(['item']);
    expect(contextual.dependsOn).toEqual(['provider']);
  });
});
