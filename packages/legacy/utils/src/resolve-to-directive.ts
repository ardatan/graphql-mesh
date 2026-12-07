import {
  buildASTSchema,
  GraphQLDirective,
  GraphQLString,
  isScalarType,
  Kind,
  parse,
  type DirectiveDefinitionNode,
  type DocumentNode,
  type GraphQLInputType,
  type GraphQLScalarType,
  type GraphQLSchema,
  type ObjectTypeDefinitionNode,
  type ScalarTypeDefinitionNode,
} from 'graphql';

/**
 * Shared Mesh `@resolveTo` directive SDL (core/v0.1), including companion
 * scalars. Used when typeDefs carry `@resolveTo` but the directive definition
 * was never composed into the schema.
 *
 * Parsed once at module load; prefer {@link RESOLVE_TO_DIRECTIVE_DEF} /
 * {@link resolveToDirective} over re-parsing this string.
 */
export const RESOLVE_TO_DIRECTIVE_SDL = /* GraphQL */ `
  scalar ResolveToSourceArgs
  scalar JSONSelection
  directive @resolveTo(
    requiredSelectionSet: String
    sourceName: String
    sourceTypeName: String
    sourceFieldName: String
    subgraph: String
    coordinate: String
    sourceSelectionSet: String
    sourceArgs: ResolveToSourceArgs
    args: ResolveToSourceArgs
    keyField: String
    keysArg: String
    valueKeyField: String
    pubsubTopic: String
    filterBy: String
    additionalArgs: ResolveToSourceArgs
    result: String
    resultSelection: JSONSelection
    resultType: String
  ) on FIELD_DEFINITION
`;

/** Once-parsed {@link RESOLVE_TO_DIRECTIVE_SDL}. */
export const RESOLVE_TO_DIRECTIVE_DEF: DocumentNode = parse(RESOLVE_TO_DIRECTIVE_SDL, {
  noLocation: true,
});

export const resolveToSourceArgsScalarDefinitionNode = RESOLVE_TO_DIRECTIVE_DEF.definitions.find(
  (d): d is ScalarTypeDefinitionNode =>
    d.kind === Kind.SCALAR_TYPE_DEFINITION && d.name.value === 'ResolveToSourceArgs',
)!;

export const jsonSelectionScalarDefinitionNode = RESOLVE_TO_DIRECTIVE_DEF.definitions.find(
  (d): d is ScalarTypeDefinitionNode =>
    d.kind === Kind.SCALAR_TYPE_DEFINITION && d.name.value === 'JSONSelection',
)!;

export const resolveToDirectiveDefinitionNode = RESOLVE_TO_DIRECTIVE_DEF.definitions.find(
  (d): d is DirectiveDefinitionNode =>
    d.kind === Kind.DIRECTIVE_DEFINITION && d.name.value === 'resolveTo',
)!;

const bootstrapQueryType: ObjectTypeDefinitionNode = {
  kind: Kind.OBJECT_TYPE_DEFINITION,
  name: { kind: Kind.NAME, value: 'Query' },
  fields: [
    {
      kind: Kind.FIELD_DEFINITION,
      name: { kind: Kind.NAME, value: '_' },
      type: {
        kind: Kind.NAMED_TYPE,
        name: { kind: Kind.NAME, value: 'String' },
      },
    },
  ],
};

const resolveToBootstrapSchema = buildASTSchema(
  {
    kind: Kind.DOCUMENT,
    definitions: [...RESOLVE_TO_DIRECTIVE_DEF.definitions, bootstrapQueryType],
  },
  { assumeValid: true, assumeValidSDL: true },
);

export const resolveToSourceArgsScalar = resolveToBootstrapSchema.getType(
  'ResolveToSourceArgs',
) as GraphQLScalarType;

export const jsonSelectionScalar = resolveToBootstrapSchema.getType(
  'JSONSelection',
) as GraphQLScalarType;

/** Default `@resolveTo` GraphQLDirective derived once from {@link RESOLVE_TO_DIRECTIVE_DEF}. */
export const resolveToDirective = resolveToBootstrapSchema.getDirective('resolveTo')!;

function scalarFromSchema(schema: GraphQLSchema, name: string, fallback: GraphQLScalarType) {
  const existing = schema.getType(name);
  if (existing != null && isScalarType(existing)) {
    return existing;
  }
  // Name already used by a non-scalar application type: use String for the
  // directive arg so we do not introduce a duplicate-named companion scalar.
  if (existing != null) {
    return GraphQLString;
  }
  return fallback;
}

function replaceNamedScalars(
  type: GraphQLInputType,
  replacements: ReadonlyMap<string, GraphQLScalarType>,
): GraphQLInputType {
  // `@resolveTo` args are bare companion scalars or String; no list/non-null wrappers.
  if (isScalarType(type)) {
    return replacements.get(type.name) ?? type;
  }
  return type;
}

/**
 * Schema-aware `@resolveTo` definition.
 *
 * Returns the shared {@link resolveToDirective} when the schema already uses
 * (or does not define) the companion scalars. Builds a new GraphQLDirective
 * only when argument types must bind to schema-local scalars (or String after
 * a name collision with a non-scalar), still attaching
 * {@link resolveToDirectiveDefinitionNode} as `astNode`.
 */
export function resolveToDirectiveForSchema(schema: GraphQLSchema): GraphQLDirective {
  const resolveToSourceArgs = scalarFromSchema(
    schema,
    'ResolveToSourceArgs',
    resolveToSourceArgsScalar,
  );
  const jsonSelection = scalarFromSchema(schema, 'JSONSelection', jsonSelectionScalar);
  if (resolveToSourceArgs === resolveToSourceArgsScalar && jsonSelection === jsonSelectionScalar) {
    return resolveToDirective;
  }
  const replacements = new Map<string, GraphQLScalarType>([
    ['ResolveToSourceArgs', resolveToSourceArgs],
    ['JSONSelection', jsonSelection],
  ]);
  const args: Record<string, { type: GraphQLInputType }> = Object.create(null);
  for (const arg of resolveToDirective.args) {
    args[arg.name] = {
      type: replaceNamedScalars(arg.type, replacements),
    };
  }
  return new GraphQLDirective({
    name: resolveToDirective.name,
    locations: [...resolveToDirective.locations],
    isRepeatable: resolveToDirective.isRepeatable,
    args,
    astNode: resolveToDirectiveDefinitionNode,
  });
}
