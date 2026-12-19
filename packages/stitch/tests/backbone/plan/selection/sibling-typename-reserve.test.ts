import {
  Kind,
  parse,
  print,
  type DirectiveNode,
  type FieldNode,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { STITCH_TYPENAME_RESPONSE_KEY } from '../../../../src/backbone/execute/runtimeTypename.js';
import { partitionSelectionsForSubschema } from '../../../../src/backbone/plan/abstract/partition.js';
import { getStitchingInfo } from '../../../../src/getStitchingInfo.js';
import { stitchSchemas } from '../../../../src/stitchSchemas.js';

function includeIf(variable: string): DirectiveNode {
  return {
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: 'include' },
    arguments: [
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'if' },
        value: { kind: Kind.VARIABLE, name: { kind: Kind.NAME, value: variable } },
      },
    ],
  };
}

function bookField(nested: SelectionSetNode, directives?: DirectiveNode[]): FieldNode {
  return {
    kind: Kind.FIELD,
    name: { kind: Kind.NAME, value: 'book' },
    selectionSet: nested,
    ...(directives ? { directives } : {}),
  };
}

describe('partitionSelectionsForSubschema sibling typename reservation', () => {
  const schema = makeExecutableSchema({
    typeDefs: /* GraphQL */ `
      type Query {
        viewer: Viewer
      }
      type Viewer {
        book: Book
      }
      type Book {
        id: ID!
        title: String
        child: Child
        author: Author
      }
      type Author {
        profile: Profile
      }
      type Profile {
        child: Child
      }
      type Child {
        id: ID!
        x: String
      }
    `,
  });
  const subschema = { schema, name: 'books', transformedSchema: schema } as any;
  const operation = parse('query { viewer { book { id } } }')
    .definitions[0] as OperationDefinitionNode;
  const planCtx = {
    schema,
    stitchingInfo: null,
    incompleteReasons: new Set(),
    context: {},
    planVars: {},
    operation,
    fragments: {},
    fieldNodesByFieldOverlay: new Map(),
    resolveToRssRemaps: new Map(),
  } as any;

  function partitionViewer(selections: FieldNode[]) {
    const selectionSet: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections,
    };
    return partitionSelectionsForSubschema(subschema, 'Viewer', selectionSet, planCtx);
  }

  function collectBookFields(selections: readonly any[]): FieldNode[] {
    const out: FieldNode[] = [];
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD && sel.name.value === 'book') {
        out.push(sel);
        continue;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT && sel.selectionSet) {
        out.push(...collectBookFields(sel.selectionSet.selections));
      }
    }
    return out;
  }

  function printedBookSets(available: ReturnType<typeof partitionViewer>['available']): string[] {
    return collectBookFields(available).map(sel =>
      print(sel.selectionSet!).replace(/\s+/g, ' ').trim(),
    );
  }

  it.each([
    {
      name: 'client __typename first, title sibling later',
      selections: [
        bookField(
          {
            kind: Kind.SELECTION_SET,
            selections: [
              {
                kind: Kind.FIELD,
                name: { kind: Kind.NAME, value: 'id' },
                alias: { kind: Kind.NAME, value: '__typename' },
              },
            ],
          },
          [includeIf('withType')],
        ),
        bookField(
          {
            kind: Kind.SELECTION_SET,
            selections: [{ kind: Kind.FIELD, name: { kind: Kind.NAME, value: 'title' } }],
          },
          [includeIf('withTitle')],
        ),
      ],
    },
    {
      name: 'title sibling first, client __typename later',
      selections: [
        bookField(
          {
            kind: Kind.SELECTION_SET,
            selections: [{ kind: Kind.FIELD, name: { kind: Kind.NAME, value: 'title' } }],
          },
          [includeIf('withTitle')],
        ),
        bookField(
          {
            kind: Kind.SELECTION_SET,
            selections: [
              {
                kind: Kind.FIELD,
                name: { kind: Kind.NAME, value: 'id' },
                alias: { kind: Kind.NAME, value: '__typename' },
              },
            ],
          },
          [includeIf('withType')],
        ),
      ],
    },
  ])('reserves across gated sibling orders: $name', ({ selections }) => {
    const { available } = partitionViewer(selections);
    const printed = printedBookSets(available);
    expect(printed).toHaveLength(2);
    // Title-only sibling must inject under the private alias, not plain __typename,
    // because the other sibling owns the __typename response key.
    const titleOnly = printed.find(p => p.includes('title') && !p.includes('id'));
    expect(titleOnly).toBeDefined();
    // Private alias names the meta field; must not also emit a bare `__typename`
    // response key that would clash with the sibling's client-owned key.
    expect(titleOnly).toContain(`${STITCH_TYPENAME_RESPONSE_KEY}: __typename`);
    expect(titleOnly!.startsWith('{ __typename') || titleOnly!.includes('{ __typename ')).toBe(
      false,
    );
  });

  it('does not force a private alias when a sibling only has meta __typename', () => {
    // Common federation queries select `__typename` everywhere. Reserving that
    // meta field would push every ensureTypename onto the private-alias path
    // and regress sticky plan time.
    const { available } = partitionViewer([
      bookField({
        kind: Kind.SELECTION_SET,
        selections: [
          { kind: Kind.FIELD, name: { kind: Kind.NAME, value: '__typename' } },
          { kind: Kind.FIELD, name: { kind: Kind.NAME, value: 'id' } },
        ],
      }),
      bookField(
        {
          kind: Kind.SELECTION_SET,
          selections: [{ kind: Kind.FIELD, name: { kind: Kind.NAME, value: 'title' } }],
        },
        [includeIf('withTitle')],
      ),
    ]);
    const printed = printedBookSets(available);
    const titleOnly = printed.find(p => p.includes('title') && !p.includes('id'));
    expect(titleOnly).toBeDefined();
    expect(titleOnly).toContain('__typename');
    expect(titleOnly).not.toContain(`${STITCH_TYPENAME_RESPONSE_KEY}:`);
  });

  it('reserves client __stitch_typename across an inline fragment boundary', () => {
    const selectionSet: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: {
            kind: Kind.NAMED_TYPE,
            name: { kind: Kind.NAME, value: 'Viewer' },
          },
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: [
              bookField({
                kind: Kind.SELECTION_SET,
                selections: [
                  {
                    kind: Kind.FIELD,
                    name: { kind: Kind.NAME, value: 'id' },
                    alias: { kind: Kind.NAME, value: '__typename' },
                  },
                ],
              }),
            ],
          },
        },
        bookField({
          kind: Kind.SELECTION_SET,
          selections: [
            {
              kind: Kind.FIELD,
              name: { kind: Kind.NAME, value: 'id' },
              alias: { kind: Kind.NAME, value: STITCH_TYPENAME_RESPONSE_KEY },
            },
          ],
        }),
      ],
    };
    const { available } = partitionSelectionsForSubschema(
      subschema,
      'Viewer',
      selectionSet,
      planCtx,
    );
    const printed = available.map(sel => print(sel).replace(/\s+/g, ' ').trim()).join(' ');
    // Fragment book must not reuse __stitch_typename for the inject alias.
    expect(printed).toContain(`${STITCH_TYPENAME_RESPONSE_KEY}_2`);
  });

  it('reserves descendant client __stitch_typename across same-key parent occurrences', () => {
    const { available } = partitionViewer([
      bookField({
        kind: Kind.SELECTION_SET,
        selections: [
          {
            kind: Kind.FIELD,
            name: { kind: Kind.NAME, value: 'child' },
            selectionSet: {
              kind: Kind.SELECTION_SET,
              selections: [
                {
                  kind: Kind.FIELD,
                  name: { kind: Kind.NAME, value: 'id' },
                  alias: { kind: Kind.NAME, value: '__typename' },
                },
              ],
            },
          },
        ],
      }),
      bookField({
        kind: Kind.SELECTION_SET,
        selections: [
          {
            kind: Kind.FIELD,
            name: { kind: Kind.NAME, value: 'child' },
            selectionSet: {
              kind: Kind.SELECTION_SET,
              selections: [
                {
                  kind: Kind.FIELD,
                  name: { kind: Kind.NAME, value: 'id' },
                  alias: { kind: Kind.NAME, value: STITCH_TYPENAME_RESPONSE_KEY },
                },
              ],
            },
          },
        ],
      }),
    ]);
    const printed = printedBookSets(available).join(' ');
    // Nested child inject must not reuse the sibling's client __stitch_typename key.
    expect(printed).toContain(`${STITCH_TYPENAME_RESPONSE_KEY}_2`);
  });

  it('reserves descendant client __typename across same-key parent occurrences', () => {
    const { available } = partitionViewer([
      bookField({
        kind: Kind.SELECTION_SET,
        selections: [
          {
            kind: Kind.FIELD,
            name: { kind: Kind.NAME, value: 'child' },
            selectionSet: {
              kind: Kind.SELECTION_SET,
              selections: [{ kind: Kind.FIELD, name: { kind: Kind.NAME, value: 'x' } }],
            },
          },
        ],
      }),
      bookField({
        kind: Kind.SELECTION_SET,
        selections: [
          {
            kind: Kind.FIELD,
            name: { kind: Kind.NAME, value: 'child' },
            selectionSet: {
              kind: Kind.SELECTION_SET,
              selections: [
                {
                  kind: Kind.FIELD,
                  name: { kind: Kind.NAME, value: 'id' },
                  alias: { kind: Kind.NAME, value: '__typename' },
                },
              ],
            },
          },
        ],
      }),
    ]);
    const printed = printedBookSets(available).join(' ');
    // Merged book.child keeps client __typename: id and injects under the private alias.
    expect(printed).toContain('__typename: id');
    expect(printed).toContain('x');
    expect(printed).toContain(`${STITCH_TYPENAME_RESPONSE_KEY}: __typename`);
  });

  it('keeps dependency-local sibling reservations when the client path is absent', () => {
    const clientReservation: FieldNode[] = [
      {
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: 'book' },
        selectionSet: {
          kind: Kind.SELECTION_SET,
          selections: [{ kind: Kind.FIELD, name: { kind: Kind.NAME, value: 'title' } }],
        },
      },
    ];
    const depSelection: SelectionSetNode = {
      kind: Kind.SELECTION_SET,
      selections: [
        {
          kind: Kind.FIELD,
          name: { kind: Kind.NAME, value: 'author' },
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: [
              {
                kind: Kind.FIELD,
                name: { kind: Kind.NAME, value: 'profile' },
                selectionSet: {
                  kind: Kind.SELECTION_SET,
                  selections: [
                    {
                      kind: Kind.FIELD,
                      name: { kind: Kind.NAME, value: 'child' },
                      selectionSet: {
                        kind: Kind.SELECTION_SET,
                        selections: [{ kind: Kind.FIELD, name: { kind: Kind.NAME, value: 'x' } }],
                      },
                    },
                    {
                      kind: Kind.FIELD,
                      name: { kind: Kind.NAME, value: 'child' },
                      selectionSet: {
                        kind: Kind.SELECTION_SET,
                        selections: [
                          {
                            kind: Kind.FIELD,
                            name: { kind: Kind.NAME, value: 'id' },
                            alias: { kind: Kind.NAME, value: '__typename' },
                          },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      ],
    };
    const { available } = partitionSelectionsForSubschema(
      subschema,
      'Book',
      depSelection,
      planCtx,
      undefined,
      undefined,
      undefined,
      clientReservation,
      [],
    );
    const printed = print(available[0] as FieldNode).replace(/\s+/g, ' ');
    expect(printed).toContain('__typename: id');
    expect(printed).toContain(`${STITCH_TYPENAME_RESPONSE_KEY}: __typename`);
    expect(printed).not.toMatch(/child \{\s*__typename\s+x/);
  });

  it('aliases a gated stub typename when a sibling owns __typename', () => {
    const thinSchema = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Query {
          viewer: Viewer
        }
        type Viewer {
          book: Book
        }
        type Book {
          id: ID!
        }
      `,
    });
    const gateway = stitchSchemas({
      subschemas: [{ schema: thinSchema, name: 'thin' }],
    });
    const stitchingInfo = getStitchingInfo(gateway)!;
    const thin = [...stitchingInfo.subschemaMap.values()][0]!;
    const { available } = partitionSelectionsForSubschema(
      thin,
      'Viewer',
      {
        kind: Kind.SELECTION_SET,
        selections: [
          bookField(
            {
              kind: Kind.SELECTION_SET,
              selections: [
                {
                  kind: Kind.FIELD,
                  name: { kind: Kind.NAME, value: 'id' },
                  alias: { kind: Kind.NAME, value: '__typename' },
                },
              ],
            },
            [includeIf('a')],
          ),
          bookField(
            {
              kind: Kind.SELECTION_SET,
              selections: [{ kind: Kind.FIELD, name: { kind: Kind.NAME, value: 'title' } }],
            },
            [includeIf('b')],
          ),
        ],
      },
      { ...planCtx, schema: gateway, stitchingInfo },
    );
    const printed = print({ kind: Kind.SELECTION_SET, selections: available } as any).replace(
      /\s+/g,
      ' ',
    );
    expect(printed).toContain('__typename: id');
    expect(printed).toContain(`${STITCH_TYPENAME_RESPONSE_KEY}: __typename`);
    expect(printed).not.toMatch(/book \{ __typename \}/);
  });
});
