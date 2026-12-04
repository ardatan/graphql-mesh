import {
  buildSchema,
  GraphQLError,
  isEnumType,
  isInterfaceType,
  isObjectType,
  type ASTNode,
  type FieldDefinitionNode,
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
} from 'graphql';
import {
  suggestionList,
  validateFederationLookupDirectives,
} from '@graphql-mesh/fusion-composition';
import { getInterpolationKeys } from '@graphql-mesh/string-interpolation';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import type { ServiceDefinition } from '@theguild/federation-composition';

export class FatalCompositionError extends Error {
  constructor(message: string) {
    super(`Fatal composition error: ${message}`);
    this.name = 'FatalCompositionError';
    Error.captureStackTrace(this, this.constructor);
  }
}

type MergeLike = {
  subgraph?: string;
  /** join__Graph enum values when carried as `@join__directive(graphs:)` */
  graphs?: string[];
  keyField?: string;
  keyArg?: string;
  key?: string[];
  argsExpr?: string;
};

type ResolveToLike = {
  sourceName?: string;
  sourceTypeName?: string;
  sourceFieldName?: string;
  sourceArgs?: Record<string, unknown>;
  additionalArgs?: Record<string, unknown>;
  keyField?: string;
  keysArg?: string;
  valueKeyField?: string;
  /** PubSub / webhook subscription wiring - no subgraph sourceName required. */
  pubsubTopic?: string;
};

const RESOLVE_TO_INTERPOLATION_ROOTS = new Set(['root', 'args', 'context', 'env', 'info']);
const ALLOWED_ROOTS_LABEL = 'root, args, context, env, info';
const GRAPHQL_NAME_RE = /^[_A-Za-z][_0-9A-Za-z]*$/;

/**
 * Compose-time DX checks so bad `@merge` / `@resolveTo` fail before Gateway
 * runtime. Understands both native Mesh apps and finalized
 * `@join__directive(name: "merge")` (graphs: owns subgraph).
 */
export function validateSupergraphSdl(supergraphSdl: string, subgraphs: ServiceDefinition[]) {
  const schema = buildSchema(supergraphSdl, {
    assumeValid: true,
    assumeValidSDL: true,
    noLocation: true,
  });
  const graphEnumToName = readJoinGraphEnumToName(schema);
  const errors: GraphQLError[] = [];
  // Federation Spec draft `@lookup` / `@is` / `@internal` when still native on the SG.
  // Join-rewritten apps are validated earlier on annotated subgraphs during compose.
  // Gate on the parsed schema (not raw SDL) so whitespace variants like `@ is` still run.
  if (schemaHasFederationLookupDirectives(schema)) {
    errors.push(...validateFederationLookupDirectives(schema));
  }
  const typeMap = schema.getTypeMap();
  for (const typeName in typeMap) {
    const type = typeMap[typeName];
    if (!type || typeName.startsWith('__')) {
      continue;
    }

    const typeDirectives = getDirectiveExtensions(type, schema);
    validateMergeDirectives({
      errors,
      locationLabel: `type ${typeName}`,
      mergeDirectives: collectMergeLike(typeDirectives),
      subgraphs,
      graphEnumToName,
      astNode: type.astNode,
    });
    validateResolveToDirectives({
      errors,
      locationLabel: `type ${typeName}`,
      resolveToDirectives: collectResolveToLike(typeDirectives),
      subgraphs,
      astNode: type.astNode,
    });

    if (!isObjectType(type) && !isInterfaceType(type)) {
      continue;
    }

    const fields = (type as GraphQLObjectType | GraphQLInterfaceType).getFields();
    for (const fieldName in fields) {
      const field = fields[fieldName] as GraphQLField<unknown, unknown>;
      const fieldDirectives = getDirectiveExtensions(field, schema);
      validateMergeDirectives({
        errors,
        locationLabel: `field ${typeName}.${fieldName}`,
        mergeDirectives: collectMergeLike(fieldDirectives),
        subgraphs,
        graphEnumToName,
        astNode: field.astNode,
        field,
        fieldTypeName: typeName,
      });
      validateResolveToDirectives({
        errors,
        locationLabel: `field ${typeName}.${fieldName}`,
        resolveToDirectives: collectResolveToLike(fieldDirectives),
        subgraphs,
        astNode: field.astNode,
      });
    }
  }

  return errors;
}

function collectResolveToLike(
  directives: Record<string, Array<Record<string, unknown>>> | undefined,
): ResolveToLike[] {
  const out: ResolveToLike[] = [];
  for (const d of directives?.resolveTo || []) {
    out.push(d as ResolveToLike);
  }
  // Finalized Mesh Compose: `@join__directive(name: "resolveTo", args:)`
  for (const d of directives?.join__directive || []) {
    if (d?.name === 'resolveTo') {
      const args = (d.args && typeof d.args === 'object' ? d.args : {}) as Record<string, unknown>;
      out.push({
        sourceName: typeof args.sourceName === 'string' ? args.sourceName : undefined,
        sourceTypeName: typeof args.sourceTypeName === 'string' ? args.sourceTypeName : undefined,
        sourceFieldName:
          typeof args.sourceFieldName === 'string' ? args.sourceFieldName : undefined,
        sourceArgs:
          args.sourceArgs && typeof args.sourceArgs === 'object'
            ? (args.sourceArgs as Record<string, unknown>)
            : undefined,
        additionalArgs:
          args.additionalArgs && typeof args.additionalArgs === 'object'
            ? (args.additionalArgs as Record<string, unknown>)
            : undefined,
        keyField: typeof args.keyField === 'string' ? args.keyField : undefined,
        keysArg: typeof args.keysArg === 'string' ? args.keysArg : undefined,
        valueKeyField: typeof args.valueKeyField === 'string' ? args.valueKeyField : undefined,
        pubsubTopic: typeof args.pubsubTopic === 'string' ? args.pubsubTopic : undefined,
      });
    }
  }
  return out;
}

function collectMergeLike(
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

function validateMergeDirectives(opts: {
  errors: GraphQLError[];
  locationLabel: string;
  mergeDirectives: MergeLike[];
  subgraphs: ServiceDefinition[];
  graphEnumToName: Map<string, string>;
  astNode?: ASTNode | null;
  field?: GraphQLField<unknown, unknown>;
  fieldTypeName?: string;
}) {
  const { errors, locationLabel, mergeDirectives, subgraphs, graphEnumToName, astNode, field } =
    opts;
  for (const mergeDirective of mergeDirectives) {
    const subgraphNames = resolveMergeSubgraphNames(mergeDirective, graphEnumToName);
    if (subgraphNames.length === 0) {
      errors.push(
        new GraphQLError(
          `Expected @merge on ${locationLabel} to name a subgraph (subgraph: or join__directive graphs:)`,
          { nodes: astNode || undefined },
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
            { nodes: astNode || undefined },
          ),
        );
        continue;
      }
      // When merge is on a Query field, keyArg should exist on that field if set.
      if (field && mergeDirective.keyArg) {
        const argNames = field.args.map(a => a.name);
        if (!argNames.includes(mergeDirective.keyArg)) {
          const suggestions = suggestionList(mergeDirective.keyArg, argNames);
          const suggestionStr = suggestions.length
            ? ` Did you mean "${suggestions.join(' or ')}"?`
            : '';
          errors.push(
            new GraphQLError(
              `@merge on ${locationLabel} references unknown argument ${mergeDirective.keyArg}${suggestionStr}`,
              { nodes: astNode || undefined },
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

function validateResolveToDirectives(opts: {
  errors: GraphQLError[];
  locationLabel: string;
  resolveToDirectives: ResolveToLike[];
  subgraphs: ServiceDefinition[];
  astNode?: ASTNode | null;
}) {
  const { errors, locationLabel, resolveToDirectives, subgraphs, astNode } = opts;
  for (const resolveToDirective of resolveToDirectives) {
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
        }),
      );
      continue;
    }
    if (!subgraph) {
      errors.push(
        new GraphQLError(
          `@resolveTo on ${locationLabel} references unknown subgraph ${subgraphName}`,
          { nodes: astNode || undefined },
        ),
      );
      continue;
    }
    validateResolveToShape(resolveToDirective, locationLabel, errors, astNode);
    if (resolveToDirective.sourceFieldName && resolveToDirective.sourceTypeName) {
      const typeDef = subgraph.typeDefs.definitions.find(
        def => 'name' in def && def.name.value === resolveToDirective.sourceTypeName,
      );
      if (!typeDef) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} references unknown type ${resolveToDirective.sourceTypeName} in subgraph ${subgraphName}`,
            { nodes: astNode || undefined },
          ),
        );
        continue;
      }
      // `__typename` is a virtual resolve target used by encapsulate - skip field lookup.
      if (resolveToDirective.sourceFieldName === '__typename') {
        continue;
      }
      const fields = ('fields' in typeDef && typeDef.fields) || ([] as FieldDefinitionNode[]);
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
            { nodes: astNode || undefined },
          ),
        );
        continue;
      }
      if (resolveToDirective.sourceArgs) {
        const argOfFields =
          'arguments' in fieldDef && fieldDef.arguments
            ? fieldDef.arguments.map(arg => arg.name.value)
            : [];
        for (const argName in resolveToDirective.sourceArgs) {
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
                { nodes: astNode || undefined },
              ),
            );
          }
        }
      }
    }
  }
}

function parseResolveToArgPath(path: string): string[] | null {
  if (!path) {
    return null;
  }
  const parts: string[] = [];
  let i = 0;
  while (i < path.length && path[i] !== '.' && path[i] !== '[' && path[i] !== ']') {
    i++;
  }
  const head = path.slice(0, i);
  if (!GRAPHQL_NAME_RE.test(head)) {
    return null;
  }
  parts.push(head);
  while (i < path.length) {
    const ch = path[i]!;
    if (ch === '.') {
      i++;
      const start = i;
      while (i < path.length && path[i] !== '.' && path[i] !== '[' && path[i] !== ']') {
        i++;
      }
      if (i === start) {
        return null;
      }
      parts.push(path.slice(start, i));
      continue;
    }
    if (ch === '[') {
      i++;
      if (i >= path.length) {
        return null;
      }
      const quote = path[i]!;
      if (quote === "'" || quote === '"') {
        let key = '';
        let j = i + 1;
        let closed = false;
        for (; j < path.length; j++) {
          const c = path[j]!;
          if (c === '\\' && j + 1 < path.length) {
            key += path[++j]!;
          } else if (c === quote && path[j + 1] === ']') {
            closed = true;
            break;
          } else {
            key += c;
          }
        }
        if (!closed || !key.length) {
          return null;
        }
        parts.push(key);
        i = j + 2;
        continue;
      }
      if (quote === '`') {
        return null;
      }
      const end = path.indexOf(']', i);
      if (end < 0) {
        return null;
      }
      const seg = path.slice(i, end);
      if (!seg.length || /[[\]'"`.]/.test(seg)) {
        return null;
      }
      parts.push(seg);
      i = end + 1;
      continue;
    }
    return null;
  }
  return parts.length > 0 ? parts : null;
}

function isValidPrefixedBracketKey(key: string, prefix: 'root' | 'args'): boolean {
  if (key === prefix || !key.startsWith(prefix)) {
    return true;
  }
  const rest = key.slice(prefix.length);
  if (rest.startsWith('#') || rest.startsWith('|')) {
    return true;
  }
  if (!rest.startsWith('[') && !rest.startsWith('.')) {
    return false;
  }
  let i = 0;
  while (i < rest.length) {
    const ch = rest[i]!;
    if (ch === '#' || ch === '|') {
      break;
    }
    if (ch === '.') {
      i++;
      const start = i;
      while (
        i < rest.length &&
        rest[i] !== '.' &&
        rest[i] !== '[' &&
        rest[i] !== ']' &&
        rest[i] !== '#' &&
        rest[i] !== '|'
      ) {
        i++;
      }
      if (i === start) {
        return false;
      }
      if (/['"`]/.test(rest.slice(start, i))) {
        return false;
      }
      continue;
    }
    if (ch === '[') {
      i++;
      if (i >= rest.length) {
        return false;
      }
      const quote = rest[i]!;
      if (quote === '`') {
        return false;
      }
      if (quote === "'" || quote === '"') {
        let len = 0;
        let j = i + 1;
        let closed = false;
        for (; j < rest.length; j++) {
          const c = rest[j]!;
          if (c === '\\' && j + 1 < rest.length) {
            j++;
            len++;
          } else if (c === quote && rest[j + 1] === ']') {
            closed = true;
            break;
          } else {
            len++;
          }
        }
        if (!closed || !len) {
          return false;
        }
        i = j + 2;
        continue;
      }
      const end = rest.indexOf(']', i);
      if (end < 0) {
        return false;
      }
      const seg = rest.slice(i, end);
      if (!seg.length || /['"`[.#|]/.test(seg)) {
        return false;
      }
      i = end + 1;
      continue;
    }
    return false;
  }
  return true;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateResolveToArgValue(
  value: unknown,
  locationLabel: string,
  argField: string,
  fullPath: string,
  errors: GraphQLError[],
  astNode?: ASTNode | null,
): void {
  if (typeof value === 'string') {
    for (const key of getInterpolationKeys(value)) {
      const normalizedKey = /^\$(?:args|env)(?:[.#|[\]]|$)/.test(key) ? key.slice(1) : key;
      const root = normalizedKey.split(/[.#|[\]]/, 1)[0] ?? '';
      if (!RESOLVE_TO_INTERPOLATION_ROOTS.has(root)) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} uses unsupported interpolation root "${root}" in ${argField}.${fullPath} (allowed roots: ${ALLOWED_ROOTS_LABEL})`,
            { nodes: astNode || undefined },
          ),
        );
        continue;
      }
      if (root === 'root' && !isValidPrefixedBracketKey(key, 'root')) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} has malformed root bracket expression "{${key}}" in ${argField}.${fullPath}`,
            { nodes: astNode || undefined },
          ),
        );
      } else if (root === 'args' && !isValidPrefixedBracketKey(normalizedKey, 'args')) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} has malformed args bracket expression "{${key}}" in ${argField}.${fullPath}`,
            { nodes: astNode || undefined },
          ),
        );
      }
    }
    return;
  }
  if (typeof value === 'boolean' || value === null) {
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isFinite(value)) {
      errors.push(
        new GraphQLError(
          `@resolveTo on ${locationLabel} has non-finite numeric value in ${argField}.${fullPath}`,
          { nodes: astNode || undefined },
        ),
      );
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      validateResolveToArgValue(
        value[i],
        locationLabel,
        argField,
        `${fullPath}[${i}]`,
        errors,
        astNode,
      );
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      const nextPath = `${fullPath}.${k}`;
      if (!parseResolveToArgPath(nextPath)) {
        errors.push(
          new GraphQLError(
            `@resolveTo on ${locationLabel} has invalid argument path "${nextPath}" in ${argField}`,
            { nodes: astNode || undefined },
          ),
        );
        continue;
      }
      validateResolveToArgValue(v, locationLabel, argField, nextPath, errors, astNode);
    }
    return;
  }
  errors.push(
    new GraphQLError(
      `@resolveTo on ${locationLabel} has unsupported value type "${typeof value}" in ${argField}.${fullPath}`,
      { nodes: astNode || undefined },
    ),
  );
}

function validateResolveToArgMap(
  argMap: Record<string, unknown> | undefined,
  locationLabel: string,
  argField: 'sourceArgs' | 'additionalArgs',
  errors: GraphQLError[],
  astNode?: ASTNode | null,
): void {
  if (!argMap) {
    return;
  }
  for (const [argName, value] of Object.entries(argMap)) {
    if (!parseResolveToArgPath(argName)) {
      errors.push(
        new GraphQLError(
          `@resolveTo on ${locationLabel} has invalid argument path "${argName}" in ${argField}`,
          { nodes: astNode || undefined },
        ),
      );
      continue;
    }
    validateResolveToArgValue(value, locationLabel, argField, argName, errors, astNode);
  }
}

function validateResolveToShape(
  resolveToDirective: ResolveToLike,
  locationLabel: string,
  errors: GraphQLError[],
  astNode?: ASTNode | null,
): void {
  const hasKeyField = Boolean(resolveToDirective.keyField);
  const hasKeysArg = Boolean(resolveToDirective.keysArg);
  const hasValueKeyField = Boolean(resolveToDirective.valueKeyField);

  if (hasKeyField && !hasKeysArg) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} specifies keyField without keysArg; batch @resolveTo requires both keyField and keysArg`,
        { nodes: astNode || undefined },
      ),
    );
  } else if (hasKeysArg && !hasKeyField) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} specifies keysArg without keyField; batch @resolveTo requires both keyField and keysArg`,
        { nodes: astNode || undefined },
      ),
    );
  } else if (hasValueKeyField && !hasKeysArg && !hasKeyField) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} specifies valueKeyField without keyField and keysArg; valueKeyField requires a batch @resolveTo`,
        { nodes: astNode || undefined },
      ),
    );
  }

  if (resolveToDirective.keysArg && !parseResolveToArgPath(resolveToDirective.keysArg)) {
    errors.push(
      new GraphQLError(
        `@resolveTo on ${locationLabel} has invalid keysArg path "${resolveToDirective.keysArg}"`,
        { nodes: astNode || undefined },
      ),
    );
  }

  validateResolveToArgMap(
    resolveToDirective.sourceArgs,
    locationLabel,
    'sourceArgs',
    errors,
    astNode,
  );
  validateResolveToArgMap(
    resolveToDirective.additionalArgs,
    locationLabel,
    'additionalArgs',
    errors,
    astNode,
  );
}

function readJoinGraphEnumToName(schema: ReturnType<typeof buildSchema>): Map<string, string> {
  const map = new Map<string, string>();
  const joinGraph = schema.getType('join__Graph');
  if (!isEnumType(joinGraph)) {
    return map;
  }
  for (const value of joinGraph.getValues()) {
    const dirs = getDirectiveExtensions(value, schema);
    const joinGraphDir = dirs?.join__graph?.[0] as { name?: string } | undefined;
    if (joinGraphDir?.name) {
      map.set(value.name, joinGraphDir.name);
    }
  }
  return map;
}

/** True when the schema defines or applies Federation Spec draft lookup directives. */
function schemaHasFederationLookupDirectives(schema: ReturnType<typeof buildSchema>): boolean {
  if (
    schema.getDirective('lookup') ||
    schema.getDirective('is') ||
    schema.getDirective('internal')
  ) {
    return true;
  }
  for (const type of Object.values(schema.getTypeMap())) {
    if ((!isObjectType(type) && !isInterfaceType(type)) || type.name.startsWith('__')) {
      continue;
    }
    const typeDirs = getDirectiveExtensions(type, schema);
    if (typeDirs?.internal?.length) {
      return true;
    }
    for (const field of Object.values(type.getFields())) {
      const fieldDirs = getDirectiveExtensions(field, schema);
      if (fieldDirs?.lookup?.length || fieldDirs?.internal?.length) {
        return true;
      }
      for (const arg of field.args) {
        if (getDirectiveExtensions(arg, schema)?.is?.length) {
          return true;
        }
      }
    }
  }
  return false;
}
