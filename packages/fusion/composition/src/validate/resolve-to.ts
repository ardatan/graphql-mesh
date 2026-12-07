import { GraphQLError, Kind, parse, type ASTNode, type FieldDefinitionNode } from 'graphql';
import { topLevelJsonSelectionArgNames } from '@graphql-mesh/json-selection';
import { normalizeResolveToArgs } from '@graphql-mesh/utils';
import type { ServiceDefinition } from '@theguild/federation-composition';
import { suggestionList } from '../suggestionList/index.js';
import { validateResolveToShape } from './resolve-to-args.js';
import { parseResolveToArgPath } from './resolve-to-paths.js';

export type ResolveToLike = {
  sourceName?: string;
  sourceTypeName?: string;
  sourceFieldName?: string;
  /** Kept as unknown so join__directive and direct paths share the same shape checks. */
  sourceArgs?: unknown;
  additionalArgs?: unknown;
  resultSelection?: string;
  result?: string;
  keyField?: string;
  keysArg?: string;
  valueKeyField?: string;
  /** PubSub / webhook subscription wiring - no subgraph sourceName required. */
  pubsubTopic?: string;
  filterBy?: string;
  requiredSelectionSet?: string;
  sourceSelectionSet?: string;
  resultType?: string;
};

/** Collect raw `@resolveTo` / `join__directive(name:"resolveTo")` argument bags. */
export function collectResolveToRaw(
  directives: Record<string, Array<Record<string, unknown>>> | undefined,
): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  for (const d of directives?.resolveTo || []) {
    out.push(d);
  }
  // Finalized Mesh Compose: `@join__directive(name: "resolveTo", args:)`
  for (const d of directives?.join__directive || []) {
    if (d?.name === 'resolveTo') {
      const args = (d.args && typeof d.args === 'object' ? d.args : {}) as Record<string, unknown>;
      out.push(args);
    }
  }
  return out;
}

/**
 * Collect normalized `@resolveTo` configs (classic field names). Alias conflicts
 * are dropped here; call `validateResolveToDirectives` for diagnostics.
 */
export function collectResolveToLike(
  directives: Record<string, Array<Record<string, unknown>>> | undefined,
): ResolveToLike[] {
  const out: ResolveToLike[] = [];
  for (const raw of collectResolveToRaw(directives)) {
    const { config, errors } = normalizeResolveToArgs(raw, 'field');
    if (errors.length || !config) {
      continue;
    }
    out.push(config);
  }
  return out;
}

export function validateResolveToDirectives(opts: {
  errors: GraphQLError[];
  locationLabel: string;
  resolveToDirectives: ResolveToLike[] | Record<string, unknown>[];
  subgraphs: ServiceDefinition[];
  astNode?: ASTNode | null;
}): void {
  const { errors, locationLabel, resolveToDirectives, subgraphs, astNode } = opts;
  for (const entry of resolveToDirectives) {
    const { config, errors: normErrors } = normalizeResolveToArgs(
      entry as Record<string, unknown>,
      locationLabel,
    );
    for (const msg of normErrors) {
      errors.push(
        new GraphQLError(msg, {
          nodes: astNode ?? undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        }),
      );
    }
    if (!config) {
      continue;
    }
    const resolveToDirective = config;
    const subgraphName = resolveToDirective.sourceName;
    // `@resolveTo(pubsubTopic:)` is valid Mesh subscription wiring (no subgraph target).
    if (!subgraphName && resolveToDirective.pubsubTopic) {
      continue;
    }
    const subgraph = subgraphs.find(s => s.name === subgraphName);
    if (!subgraphName) {
      errors.push(
        new GraphQLError(`Expected @resolveTo on ${locationLabel} to have a sourceName argument`, {
          nodes: astNode ?? undefined,
          extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
        }),
      );
      continue;
    }
    if (!resolveToDirective.sourceFieldName) {
      errors.push(
        new GraphQLError(
          `Expected @resolveTo on ${locationLabel} to have a sourceFieldName argument`,
          {
            nodes: astNode ?? undefined,
            extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
          },
        ),
      );
      continue;
    }
    if (!resolveToDirective.sourceTypeName) {
      errors.push(
        new GraphQLError(
          `Expected @resolveTo on ${locationLabel} to have a sourceTypeName argument`,
          {
            nodes: astNode ?? undefined,
            extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
          },
        ),
      );
      continue;
    }
    if (!subgraph) {
      errors.push(
        new GraphQLError(
          `@resolveTo on ${locationLabel} references unknown subgraph ${subgraphName}`,
          {
            nodes: astNode || undefined,
            extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
          },
        ),
      );
      continue;
    }
    validateResolveToShape(resolveToDirective, locationLabel, errors, astNode);
    if (resolveToDirective.sourceFieldName && resolveToDirective.sourceTypeName) {
      const subgraphDoc =
        typeof subgraph.typeDefs === 'string'
          ? parse(subgraph.typeDefs, { noLocation: true })
          : subgraph.typeDefs;
      const typeDefs = subgraphDoc.definitions.filter(
        def => 'name' in def && def.name?.value === resolveToDirective.sourceTypeName,
      );
      if (typeDefs.length === 0) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} references unknown type ${resolveToDirective.sourceTypeName} in subgraph ${subgraphName}`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
            },
          ),
        );
        continue;
      }
      // `__typename` is a virtual resolve target used by encapsulate - skip field lookup.
      if (resolveToDirective.sourceFieldName === '__typename') {
        continue;
      }
      const fields: FieldDefinitionNode[] = [];
      for (const typeDef of typeDefs) {
        if ('fields' in typeDef && typeDef.fields) {
          for (const field of typeDef.fields) {
            if (field.kind === Kind.FIELD_DEFINITION) {
              fields.push(field);
            }
          }
        }
      }
      const fieldName = resolveToDirective.sourceFieldName;
      const fieldDef = fields.find(f => f.name.value === fieldName);
      if (!fieldDef) {
        const suggestions = suggestionList(
          fieldName,
          fields.map(f => f.name.value),
        );
        const suggestionStr = suggestions.length
          ? ` Did you mean "${suggestions.join(' or ')}"?`
          : '';
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} references unknown field ${fieldName} in subgraph ${subgraphName}${suggestionStr}`,
            {
              nodes: astNode || undefined,
              extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
            },
          ),
        );
        continue;
      }
      const argOfFields =
        'arguments' in fieldDef && fieldDef.arguments
          ? fieldDef.arguments.map(arg => arg.name.value)
          : [];
      if (
        resolveToDirective.sourceArgs &&
        typeof resolveToDirective.sourceArgs === 'object' &&
        !Array.isArray(resolveToDirective.sourceArgs)
      ) {
        for (const argName in resolveToDirective.sourceArgs as Record<string, unknown>) {
          const parsedPath = parseResolveToArgPath(argName);
          if (!parsedPath) {
            continue;
          }
          const topArgName = parsedPath[0]!;
          if (!argOfFields.includes(topArgName)) {
            const suggestions = suggestionList(topArgName, argOfFields);
            const suggestionStr = suggestions.length
              ? ` Did you mean "${suggestions.join(' or ')}"?`
              : '';
            errors.push(
              new GraphQLError(
                `@resolveTo on ${locationLabel} references unknown argument ${topArgName} in field ${fieldName} of subgraph ${subgraphName}${suggestionStr}`,
                {
                  nodes: astNode || undefined,
                  extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
                },
              ),
            );
          }
        }
      }
      if (
        typeof resolveToDirective.sourceArgs === 'string' &&
        resolveToDirective.sourceArgs.trim()
      ) {
        const jsonArgNames = new Set(
          topLevelJsonSelectionArgNames(resolveToDirective.sourceArgs.trim()),
        );
        for (const topArgName of jsonArgNames) {
          if (!argOfFields.includes(topArgName)) {
            const suggestions = suggestionList(topArgName, argOfFields);
            const suggestionStr = suggestions.length
              ? ` Did you mean "${suggestions.join(' or ')}"?`
              : '';
            errors.push(
              new GraphQLError(
                `@resolveTo on ${locationLabel} references unknown argument ${topArgName} in field ${fieldName} of subgraph ${subgraphName}${suggestionStr}`,
                {
                  nodes: astNode || undefined,
                  extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
                },
              ),
            );
          }
        }
      }
      if (resolveToDirective.keysArg) {
        const parsedKeysArg = parseResolveToArgPath(resolveToDirective.keysArg);
        if (parsedKeysArg) {
          const topArgName = parsedKeysArg[0]!;
          if (!argOfFields.includes(topArgName)) {
            const suggestions = suggestionList(topArgName, argOfFields);
            const suggestionStr = suggestions.length
              ? ` Did you mean "${suggestions.join(' or ')}"?`
              : '';
            errors.push(
              new GraphQLError(
                `@resolveTo on ${locationLabel} references unknown argument ${topArgName} in field ${fieldName} of subgraph ${subgraphName}${suggestionStr}`,
                {
                  nodes: astNode || undefined,
                  extensions: { code: 'INVALID_RESOLVE_TO_DIRECTIVE' },
                },
              ),
            );
          }
        }
      }
    }
  }
}
