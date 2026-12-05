import type {
  ConstArgumentNode,
  ConstDirectiveNode,
  ConstValueNode,
  DocumentNode,
  EnumTypeDefinitionNode,
} from 'graphql';
import { Kind } from 'graphql';
import { astFromValueUntyped } from '@graphql-tools/utils';
import { prepareJoinDirectiveArgs } from '../ast-from-value-block.js';
import { getStringArg } from './format.js';

export const CACHE_TAG_SUPERGRAPH_SPEC = 'https://specs.apollo.dev/cacheTag/v0.1';
const JOIN_V05 = 'https://specs.apollo.dev/join/v0.5';

export const JOIN_DIRECTIVE_DEFS = /* GraphQL */ `
  directive @join__directive(
    graphs: [join__Graph!]
    name: String!
    args: join__DirectiveArguments
  ) repeatable on SCHEMA | OBJECT | INTERFACE | FIELD_DEFINITION
  scalar join__DirectiveArguments
`;

export function buildCacheTagJoinDirective(graphs: string[], format: string): ConstDirectiveNode {
  const argsNode = astFromValueUntyped(prepareJoinDirectiveArgs({ format })) as ConstValueNode;
  return {
    kind: Kind.DIRECTIVE,
    name: { kind: Kind.NAME, value: 'join__directive' },
    arguments: [
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'graphs' },
        value: {
          kind: Kind.LIST,
          values: graphs.map(g => ({ kind: Kind.ENUM, value: g })),
        },
      },
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'name' },
        value: { kind: Kind.STRING, value: 'cacheTag' },
      },
      {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'args' },
        value: argsNode,
      },
    ],
  };
}

export function ensureCacheTagSupergraphLinks(
  directives: readonly ConstDirectiveNode[] | undefined,
): ConstDirectiveNode[] {
  let hasCacheTagLink = false;
  const next = (directives || []).map(dir => {
    if (dir.name.value !== 'link') {
      return dir;
    }
    const url = getStringArg(dir, 'url');
    if (
      url === CACHE_TAG_SUPERGRAPH_SPEC ||
      url?.startsWith('https://specs.apollo.dev/cacheTag/')
    ) {
      hasCacheTagLink = true;
      return dir;
    }
    if (url?.startsWith('https://specs.apollo.dev/join/') && url !== JOIN_V05) {
      const joinUrlArg: ConstArgumentNode = {
        kind: Kind.ARGUMENT,
        name: { kind: Kind.NAME, value: 'url' },
        value: { kind: Kind.STRING, value: JOIN_V05 },
      };
      return {
        ...dir,
        arguments: (dir.arguments || []).map(arg => (arg.name.value === 'url' ? joinUrlArg : arg)),
      };
    }
    return dir;
  });

  if (!hasCacheTagLink) {
    const cacheTagLink: ConstDirectiveNode = {
      kind: Kind.DIRECTIVE,
      name: { kind: Kind.NAME, value: 'link' },
      arguments: [
        {
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: 'url' },
          value: { kind: Kind.STRING, value: CACHE_TAG_SUPERGRAPH_SPEC },
        },
        {
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: 'for' },
          value: { kind: Kind.ENUM, value: 'EXECUTION' },
        },
      ],
    };
    const lastLinkIndex = next.reduce(
      (last, dir, idx) => (dir.name.value === 'link' ? idx : last),
      -1,
    );
    if (lastLinkIndex >= 0) {
      next.splice(lastLinkIndex + 1, 0, cacheTagLink);
    } else {
      next.push(cacheTagLink);
    }
  }

  return next;
}

export function readJoinGraphMaps(document: DocumentNode): {
  subgraphToGraphEnum: Map<string, string>;
  graphEnumToSubgraph: Map<string, string>;
} {
  const subgraphToGraphEnum = new Map<string, string>();
  const graphEnumToSubgraph = new Map<string, string>();
  for (const def of document.definitions) {
    if (def.kind !== Kind.ENUM_TYPE_DEFINITION || def.name.value !== 'join__Graph') {
      continue;
    }
    for (const value of (def as EnumTypeDefinitionNode).values || []) {
      const graphDir = value.directives?.find(d => d.name.value === 'join__graph');
      const name = graphDir ? getStringArg(graphDir, 'name') : value.name.value;
      if (name) {
        subgraphToGraphEnum.set(name, value.name.value);
        graphEnumToSubgraph.set(value.name.value, name);
      }
    }
  }
  return { subgraphToGraphEnum, graphEnumToSubgraph };
}
