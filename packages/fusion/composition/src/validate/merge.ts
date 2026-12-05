import { GraphQLError, type ASTNode, type GraphQLField } from 'graphql';
import type { ServiceDefinition } from '@theguild/federation-composition';
import { suggestionList } from '../suggestionList/index.js';

export type MergeLike = {
  subgraph?: string;
  /** join__Graph enum values when carried as `@join__directive(graphs:)` */
  graphs?: string[];
  keyField?: string;
  keyArg?: string;
  key?: string[];
  argsExpr?: string;
};

export function collectMergeLike(
  directives: Record<string, Array<Record<string, unknown>>> | undefined,
): MergeLike[] {
  const out: MergeLike[] = [];
  for (const d of directives?.merge || []) {
    out.push(d as MergeLike);
  }
  // Finalized Mesh Compose: `@join__directive(name: "merge", graphs:, args:)`
  for (const d of directives?.join__directive || []) {
    if (d?.name === 'merge') {
      const args = (d.args && typeof d.args === 'object' ? d.args : {}) as Record<string, unknown>;
      out.push({
        graphs: Array.isArray(d.graphs) ? (d.graphs as string[]) : undefined,
        subgraph: typeof args.subgraph === 'string' ? args.subgraph : undefined,
        keyField: typeof args.keyField === 'string' ? args.keyField : undefined,
        keyArg: typeof args.keyArg === 'string' ? args.keyArg : undefined,
        key: Array.isArray(args.key) ? (args.key as string[]) : undefined,
        argsExpr: typeof args.argsExpr === 'string' ? args.argsExpr : undefined,
      });
    }
  }
  return out;
}

export function validateMergeDirectives(opts: {
  errors: GraphQLError[];
  locationLabel: string;
  mergeDirectives: MergeLike[];
  subgraphs: ServiceDefinition[];
  graphEnumToName: Map<string, string>;
  astNode?: ASTNode | null;
  field?: GraphQLField<unknown, unknown>;
}): void {
  const { errors, locationLabel, mergeDirectives, subgraphs, graphEnumToName, astNode, field } =
    opts;
  for (const mergeDirective of mergeDirectives) {
    const subgraphNames = resolveMergeSubgraphNames(mergeDirective, graphEnumToName);
    if (subgraphNames.length === 0) {
      errors.push(
        new GraphQLError(
          `Expected @merge on ${locationLabel} to name a subgraph (subgraph: or join__directive graphs:)`,
          {
            nodes: astNode || undefined,
            extensions: { code: 'INVALID_MERGE_DIRECTIVE' },
          },
        ),
      );
      continue;
    }
    for (const subgraphName of subgraphNames) {
      const subgraph = subgraphs.find(s => s.name === subgraphName);
      if (!subgraph) {
        errors.push(
          new GraphQLError(
            `@merge on ${locationLabel} references unknown subgraph ${subgraphName}`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_MERGE_DIRECTIVE' },
            },
          ),
        );
        continue;
      }
      // When merge is on a Query field, the first segment of keyArg (which may be a
      // dotted path such as `input.id`) should be an argument of that field.
      if (field && mergeDirective.keyArg) {
        const argNames = field.args.map(a => a.name);
        const keyArgRoot = mergeDirective.keyArg.split('.')[0]!;
        if (!argNames.includes(keyArgRoot)) {
          const suggestions = suggestionList(keyArgRoot, argNames);
          const suggestionStr = suggestions.length
            ? ` Did you mean "${suggestions.join(' or ')}"?`
            : '';
          errors.push(
            new GraphQLError(
              `@merge on ${locationLabel} references unknown argument ${mergeDirective.keyArg}${suggestionStr}`,
              {
                nodes: astNode || undefined,
                extensions: { code: 'INVALID_MERGE_DIRECTIVE' },
              },
            ),
          );
        }
      }
    }
  }
}

function resolveMergeSubgraphNames(
  mergeDirective: MergeLike,
  graphEnumToName: Map<string, string>,
): string[] {
  if (typeof mergeDirective.subgraph === 'string' && mergeDirective.subgraph) {
    return [mergeDirective.subgraph];
  }
  if (!mergeDirective.graphs?.length) {
    return [];
  }
  return mergeDirective.graphs.map(g => graphEnumToName.get(g) || g);
}
