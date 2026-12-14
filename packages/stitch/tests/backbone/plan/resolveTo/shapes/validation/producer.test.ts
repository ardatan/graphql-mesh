import { parse } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { makeExecutableSchema } from '@graphql-tools/schema';
import { extractResolveToResultFromSelection } from '../../../../../../src/backbone/execute/resolveTo/write';
import {
  buildQueryPlan,
  getBackboneExecutorBySchema,
  type QueryPlanBuildNode,
} from '../../../../../../src/backbone/index';
import {
  normalizePrefixedBrackets,
  parseResolveToArgPath,
} from '../../../../../../src/backbone/plan/resolveTo/arg/index';
import { remapRootPathsInResolveToTemplates } from '../../../../../../src/backbone/plan/resolveTo/deps';
import { applyResolveToJsonSelection } from '../../../../../../src/backbone/plan/resolveTo/jsonSelection/index';
import { stitchSchemas } from '../../../../../../src/stitchSchemas';
import { exec, findResolveToNode, makeTargetSchema } from '../helpers';
import { planTree } from '../../../../planTree';

describe('producer waits and isolation remaps', () => {
  it('adds BatchFetch producer wait for pointer-suffixed parent paths in array additionalArgs', async () => {
    const targetsSubgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Target {
          id: ID!
          authorId: ID!
        }
        type Query {
          targets: [Target!]!
        }
      `,
      resolvers: {
        Query: {
          targets: () => [{ id: 't1', authorId: 'a1' }],
        },
      },
    });
    const accountsSubgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Account {
          num: String!
        }
        type Target {
          id: ID!
          account: Account
        }
        type Query {
          targetById(id: ID!): Target
        }
      `,
      resolvers: {
        Query: {
          targetById: (_: unknown, { id }: { id: string }) => ({
            id,
            account: { num: `acct-${id}` },
          }),
        },
      },
    });
    const itemsSubgraph = makeExecutableSchema({
      typeDefs: /* GraphQL */ `
        type Item {
          key: String
        }
        type Query {
          batchItems(ids: [ID!]!, tags: [String!]): [Item]
        }
      `,
      resolvers: {
        Query: {
          batchItems: (_: unknown, args: { ids: string[]; tags?: string[] }) =>
            args.ids.map(id => ({ key: `${id}:${(args.tags ?? []).join(',')}` })),
        },
      },
    });

    const schema = stitchSchemas({
      subschemas: [
        {
          name: 'Targets',
          schema: targetsSubgraph,
          executor: createDefaultExecutor(targetsSubgraph),
        },
        {
          name: 'Accounts',
          schema: accountsSubgraph,
          executor: createDefaultExecutor(accountsSubgraph),
          merge: {
            Target: {
              selectionSet: '{ id }',
              fieldName: 'targetById',
              args: ({ id }: { id: string }) => ({ id }),
            },
          },
        },
        {
          name: 'Items',
          schema: itemsSubgraph,
          executor: createDefaultExecutor(itemsSubgraph),
        },
      ],
      typeDefs: /* GraphQL */ `
        extend type Target {
          item: Item
        }
      `,
      resolvers: {
        Target: {
          item: () => null,
        },
      },
    });

    const field = (schema.getType('Target') as any).getFields().item;
    field.extensions = {
      ...field.extensions,
      directives: {
        resolveTo: [
          {
            sourceName: 'Items',
            sourceTypeName: 'Query',
            sourceFieldName: 'batchItems',
            keyField: 'authorId',
            keysArg: 'ids',
            additionalArgs: {
              tags: ['{root.account#/num}'],
            },
          },
        ],
      },
    };

    const document = parse(/* GraphQL */ `
      {
        targets {
          account {
            num
          }
          item {
            key
          }
        }
      }
    `);
    const plan = buildQueryPlan(schema, document.definitions[0] as any, {}, undefined);
    expect(plan.incompleteReasons).toEqual(new Set());
    const nodes: QueryPlanBuildNode[] = [];
    const walk = (n: QueryPlanBuildNode | undefined) => {
      if (!n) return;
      nodes.push(n);
      if ('continue' in n && n.continue) walk(n.continue);
      if ('nodes' in n) {
        for (const child of n.nodes) walk(child);
      }
      if (n.kind === 'ConditionNode') {
        walk(n.ifClause);
        walk(n.elseClause);
      }
    };
    walk(planTree(plan));
    const accountNode = nodes.find(
      (h): h is Extract<QueryPlanBuildNode, { kind: 'FetchNode' }> =>
        h.kind === 'FetchNode' && h.subschema?.name === 'Accounts',
    );
    const itemBatch = nodes.find(
      (h): h is Extract<QueryPlanBuildNode, { kind: 'BatchFetchNode' }> =>
        h.kind === 'BatchFetchNode' && h.resolveToBatch?.responseKey === 'item',
    );
    expect(accountNode?.id).toBeTruthy();
    expect(itemBatch?.dependsOn).toContain(accountNode!.id);

    const result = await exec(getBackboneExecutorBySchema(schema), { document, context: {} });
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({
      targets: [{ account: { num: 'acct-t1' }, item: { key: 'a1:acct-t1' } }],
    });
  });

  it('remaps bracket-indexed {root.profile[0].id} in string and array templates', () => {
    const remapped = remapRootPathsInResolveToTemplates(
      {
        id: '{root.profile[0].id}',
        tags: ['{root.profile[0].id}', '{root.profile#/id}', '{root.other[0].id}'],
        nested: { ref: '{root.profile[1].code}' },
      },
      { profile: '__mesh_rss_profile' },
    );
    expect(remapped).toEqual({
      id: '{root.__mesh_rss_profile[0].id}',
      tags: [
        '{root.__mesh_rss_profile[0].id}',
        '{root.__mesh_rss_profile#/id}',
        '{root.other[0].id}',
      ],
      nested: { ref: '{root.__mesh_rss_profile[1].code}' },
    });
  });

  it('remaps unquoted bracket {root[profile]...} in string and array leaves', () => {
    const remapped = remapRootPathsInResolveToTemplates(
      {
        id: '{root[profile][0].id}',
        tags: ['{root[profile][0].id}', '{root[other][0].id}'],
      },
      { profile: '__mesh_rss_profile' },
    );
    expect(remapped).toEqual({
      id: '{root[__mesh_rss_profile][0].id}',
      tags: ['{root[__mesh_rss_profile][0].id}', '{root[other][0].id}'],
    });
  });

  it.each([
    ['{root.profile}', '{root.__mesh_rss_profile}'],
    ['{root.profile.id}', '{root.__mesh_rss_profile.id}'],
    ['{root.profile[0].id}', '{root.__mesh_rss_profile[0].id}'],
    ['{root.profile#/id}', '{root.__mesh_rss_profile#/id}'],
    ['{root.profile.id|uppercase}', '{root.__mesh_rss_profile.id|uppercase}'],
    ['{root.profile.id:none}', '{root.__mesh_rss_profile.id:none}'],
    ['{root[profile][0].id}', '{root[__mesh_rss_profile][0].id}'],
    ["{root['profile'].id}", "{root['__mesh_rss_profile'].id}"],
    ['{root["profile"].id}', '{root["__mesh_rss_profile"].id}'],
    ["{root['profile']|uppercase}", "{root['__mesh_rss_profile']|uppercase}"],
    ["{root['pro\\file'].id}", "{root['__mesh_rss_profile'].id}"],
    ['{root["pro\\file"].id}', '{root["__mesh_rss_profile"].id}'],
    ["{root['pro\\file']['x']}", "{root['__mesh_rss_profile']['x']}"],
    ['{root#/profile/0/id}', '{root#/__mesh_rss_profile/0/id}'],
    ['{root#/profile/id|uppercase}', '{root#/__mesh_rss_profile/id|uppercase}'],
    [
      '{root.profile.id}-{root.other.id}-{root#/profile/id}',
      '{root.__mesh_rss_profile.id}-{root.other.id}-{root#/__mesh_rss_profile/id}',
    ],
    ['{root.other.id}', '{root.other.id}'],
    ['{root.profileExtra.id}', '{root.profileExtra.id}'],
    ['{root[other][0]}', '{root[other][0]}'],
    ['{root#/other/0/id}', '{root#/other/0/id}'],
    ['{root}', '{root}'],
    ['{args.profile}', '{args.profile}'],
    ['profile', 'profile'],
  ])('remaps root reference %s', (template, expected) => {
    const remaps = { profile: '__mesh_rss_profile' };
    const remapped = remapRootPathsInResolveToTemplates(
      { str: template, list: [template, 7, true], nested: { deep: [{ leaf: template }] } },
      remaps,
    );
    expect(remapped).toEqual({
      str: expected,
      list: [expected, 7, true],
      nested: { deep: [{ leaf: expected }] },
    });
  });
});
