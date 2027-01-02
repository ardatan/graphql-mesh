import {
  buildASTSchema,
  execute,
  getNamedType,
  Kind,
  parse,
  print,
  validate,
  type DocumentNode,
  type ExecutionResult,
  type GraphQLError,
  type GraphQLFieldResolver,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import type { ExecutionRequest } from '@graphql-tools/utils';
import { keyValue, objectOfKey, ROOT, type DataSet, type Obj, type ReadField } from './data.js';
import { fieldSets, isExternal, mergeKey, type Metadata } from './metadata.js';
import type { SchemaDefinition } from './schemas/index.js';

const DIRECTIVES = {
  federation: /* GraphQL */ `
    directive @key(fields: String!, resolvable: Boolean = true) repeatable on OBJECT | INTERFACE
    directive @shareable repeatable on OBJECT | FIELD_DEFINITION
    directive @external on OBJECT | FIELD_DEFINITION
    directive @provides(fields: String!) on FIELD_DEFINITION
    directive @requires(fields: String!) on FIELD_DEFINITION
    scalar _Any
  `,
  stitching: /* GraphQL */ `
    directive @key(selectionSet: String!) on OBJECT
    directive @merge(keyField: String) on FIELD_DEFINITION
  `,
};

export interface SubgraphRequest {
  subgraph: string;
  query: string;
  variables: Record<string, any> | undefined;
}

/** An object inside a subgraph, with what the subgraph knows about it besides its own fields. */
interface SubgraphObj extends Obj {
  /** Fields that `@provides` made available on this path. */
  provided?: SelectionSetNode;
  /** What the gateway sent for this entity. */
  representation?: Record<string, unknown>;
}

/** What a subgraph resolver knows about the request it is part of. */
interface SubgraphContext {
  data: DataSet;
  reportMistake(mistake: string): void;
}

export interface Subgraph {
  schema: GraphQLSchema;
  execute(
    request: ExecutionRequest,
    context: SubgraphContext,
  ): ExecutionResult | Promise<ExecutionResult>;
}

/**
 * A subgraph that is as strict as a careful real one. It fails and reports a request that is not
 * valid GraphQL, reads a field it does not own, sends a wrong key, or has a missing or wrong
 * `@requires` input. The report matters because Mesh can lose the error, and because a wrong
 * request can still end in the right data.
 */
export function createSubgraph(
  name: string,
  sdl: string,
  directives: SchemaDefinition['directives'],
  publicSchema: GraphQLSchema,
  metadata: Metadata,
  readField: ReadField,
): Subgraph {
  const schema = buildASTSchema(
    parse(
      [DIRECTIVES[directives], sdl, directives === 'federation' ? entitiesField(sdl, name) : '']
        .filter(Boolean)
        .join('\n'),
    ),
  );

  const fail = (context: SubgraphContext, mistake: string): Error => {
    context.reportMistake(mistake);
    return new Error(mistake);
  };

  /**
   * One key must be complete, and no other key field may have a wrong value. A null in a key that
   * is not needed is allowed: Hive Router sends that too.
   */
  const lookUp = (
    typename: string,
    representation: Record<string, unknown>,
    context: SubgraphContext,
  ): SubgraphObj | Error => {
    const keys = metadata.keys(typename, name);
    const complete = keys.find(fields => fields.every(field => representation[field] != null));
    const entity = complete && objectOfKey(typename, representation[complete[0]!]);
    const isRight =
      entity &&
      keys
        .flat()
        .every(
          field =>
            representation[field] == null ||
            representation[field] === keyValue(publicSchema, entity, field),
        );
    return isRight
      ? { ...entity, representation }
      : fail(
          context,
          `Wrong key: ${name} cannot find ${typename} by ${JSON.stringify(representation)}`,
        );
  };

  const fieldResolver: GraphQLFieldResolver<SubgraphObj | undefined, SubgraphContext> = (
    source,
    args,
    context,
    { fieldName, parentType },
  ) => {
    if (fieldName === '_entities') {
      return args.representations.map((representation: Record<string, unknown>) =>
        lookUp(String(representation.__typename), representation, context),
      );
    }
    const field = parentType.getFields()[fieldName]!;
    const keyField = mergeKey(field.astNode!);
    if (keyField) {
      const [values] = Object.values(args) as unknown[][];
      return values!.map(value =>
        lookUp(getNamedType(field.type).name, { [keyField]: value }, context),
      );
    }

    const obj: SubgraphObj = source ?? ROOT;
    const coordinate = `${parentType.name}.${fieldName}`;
    const provided = findProvided(obj.provided, obj.__typename, fieldName);
    if (isExternal(field.astNode!) && !provided) {
      throw fail(context, `Field not provided: ${name} cannot resolve ${coordinate} here`);
    }
    let required: Record<string, unknown> | undefined;
    for (const input of metadata.requiredFields(obj.__typename, fieldName)) {
      const value = obj.representation?.[input];
      const expected = readField(context.data, obj, input, {});
      if (value !== expected) {
        throw fail(
          context,
          value === undefined
            ? `Missing @requires input: ${name} needs ${input} for ${coordinate}`
            : `Wrong @requires input: ${name} got ${input} ${JSON.stringify(value)} instead of ${JSON.stringify(expected)} for ${coordinate}`,
        );
      }
      required = { ...required, [input]: value };
    }
    const [ownProvided] = fieldSets(field.astNode!, 'provides', 'fields');
    return withProvided(
      readField(context.data, obj, fieldName, args, required),
      ownProvided ?? provided?.selectionSet,
    );
  };

  // The data sets and both executors repeat most requests word for word.
  const parsed = new Map<string, { document: DocumentNode; errors: readonly GraphQLError[] }>();
  const parseRequest = (query: string) => {
    let entry = parsed.get(query);
    if (!entry) {
      const document = parse(query);
      entry = { document, errors: validate(schema, document) };
      if (parsed.size > 100) {
        parsed.clear();
      }
      parsed.set(query, entry);
    }
    return entry;
  };

  return {
    schema,
    async execute(request, context) {
      const { document, errors } = parseRequest(print(request.document));
      const result: ExecutionResult = errors.length
        ? { errors }
        : await execute({
            schema,
            document,
            variableValues: request.variables,
            contextValue: context,
            fieldResolver,
            typeResolver: value => (value as Obj).__typename,
          });
      if (result.data === undefined) {
        context.reportMistake(`Invalid request: ${name} says ${result.errors![0]!.message}`);
      }
      return result;
    },
  };
}

function entitiesField(sdl: string, name: string): string {
  const objects = parse(sdl).definitions.filter(d => d.kind === Kind.OBJECT_TYPE_DEFINITION);
  const entities = objects.filter(d => fieldSets(d, 'key', 'fields').length);
  if (!entities.length) {
    throw new Error(`${name} has no entities`);
  }
  return /* GraphQL */ `
    union _Entity = ${entities.map(d => d.name.value).join(' | ')}
    ${objects.some(d => d.name.value === 'Query') ? 'extend type Query' : 'type Query'} {
      _entities(representations: [_Any!]!): [_Entity]!
    }
  `;
}

function findProvided(
  provided: SelectionSetNode | undefined,
  typename: string,
  field: string,
): { selectionSet?: SelectionSetNode } | undefined {
  for (const selection of provided?.selections ?? []) {
    if (selection.kind === Kind.FIELD && selection.name.value === field) {
      return selection;
    }
    if (
      selection.kind === Kind.INLINE_FRAGMENT &&
      selection.typeCondition?.name.value === typename
    ) {
      const found = findProvided(selection.selectionSet, typename, field);
      if (found) {
        return found;
      }
    }
  }
  return undefined;
}

function withProvided(value: any, provided: SelectionSetNode | undefined): any {
  if (!provided || value === null || typeof value !== 'object') {
    return value;
  }
  return Array.isArray(value)
    ? value.map(item => withProvided(item, provided))
    : { ...value, provided };
}
