import {
  Kind,
  parse,
  type ConstDirectiveNode,
  type FieldDefinitionNode,
  type OperationDefinitionNode,
  type SelectionSetNode,
  type TypeNode,
} from 'graphql';

/** What the directives in the subgraphs say about types and fields. */
export interface Metadata {
  /** The keys that a subgraph can look an entity up by, each a list of field names. */
  keys(typename: string, subgraph: string): readonly (readonly string[])[];
  isKeyField(typename: string, fieldName: string): boolean;
  /** The names of all key fields. */
  keyNames: readonly string[];
  /** The names of all `@requires` inputs. */
  requiredNames: readonly string[];
  /** The `@requires` inputs of a field. */
  requiredFields(typename: string, fieldName: string): readonly string[];
  /** Whether some `@requires` reads this field. */
  isRequired(typename: string, fieldName: string): boolean;
  /** The fields that `@provides` on this field makes available on its type. */
  providedFields(typename: string, fieldName: string): ReadonlySet<string>;
  /** The subgraphs that can resolve a field. */
  owners(typename: string, fieldName: string): ReadonlySet<string>;
}

const NONE: ReadonlySet<string> = new Set();

export function createMetadata(subgraphs: Readonly<Record<string, string>>): Metadata {
  const keys = new Map<string, string[][]>();
  const keyFields = new Set<string>();
  const requires = new Map<string, string[]>();
  const required = new Set<string>();
  const provides = new Map<string, Set<string>>();
  const owners = new Map<string, Set<string>>();

  const addKey = (typename: string, subgraph: string, fields: string[]) => {
    const id = `${typename}@${subgraph}`;
    keys.set(id, [...(keys.get(id) ?? []), fields]);
    fields.forEach(field => keyFields.add(`${typename}.${field}`));
  };

  for (const [subgraph, sdl] of Object.entries(subgraphs)) {
    for (const definition of parse(sdl).definitions) {
      if (definition.kind !== Kind.OBJECT_TYPE_DEFINITION) {
        continue;
      }
      const typename = definition.name.value;
      for (const key of fieldSets(definition, 'key', 'fields')) {
        addKey(typename, subgraph, fieldNames(key));
      }
      for (const field of definition.fields ?? []) {
        const lookup = mergeKey(field);
        if (lookup) {
          addKey(namedType(field.type), subgraph, [lookup]);
          continue;
        }
        const coordinate = `${typename}.${field.name.value}`;
        if (!isExternal(field)) {
          owners.set(coordinate, (owners.get(coordinate) ?? new Set()).add(subgraph));
        }
        for (const provided of fieldSets(field, 'provides', 'fields')) {
          provides.set(coordinate, new Set(topLevelNames(provided)));
        }
        for (const inputs of fieldSets(field, 'requires', 'fields')) {
          requires.set(coordinate, fieldNames(inputs));
          fieldNames(inputs).forEach(name => required.add(`${typename}.${name}`));
        }
      }
    }
  }

  return {
    keys: (typename, subgraph) => keys.get(`${typename}@${subgraph}`) ?? [],
    isKeyField: (typename, fieldName) => keyFields.has(`${typename}.${fieldName}`),
    keyNames: fieldNamesOf(keyFields),
    requiredNames: fieldNamesOf(required),
    requiredFields: (typename, fieldName) => requires.get(`${typename}.${fieldName}`) ?? [],
    isRequired: (typename, fieldName) => required.has(`${typename}.${fieldName}`),
    providedFields: (typename, fieldName) => provides.get(`${typename}.${fieldName}`) ?? NONE,
    owners: (typename, fieldName) => owners.get(`${typename}.${fieldName}`) ?? NONE,
  };
}

function fieldNamesOf(coordinates: ReadonlySet<string>): string[] {
  return [...new Set([...coordinates].map(coordinate => coordinate.split('.')[1]!))].sort();
}

type WithDirectives = { readonly directives?: readonly ConstDirectiveNode[] };

export function isExternal(node: WithDirectives): boolean {
  return node.directives?.some(d => d.name.value === 'external') ?? false;
}

/** The key field of a root field with `@merge`, which looks entities up by that key. */
export function mergeKey(field: FieldDefinitionNode): string | undefined {
  return directiveArguments(field, 'merge', 'keyField')[0];
}

/** The parsed field sets of a directive such as `@key(fields: "id")`, one per use. */
export function fieldSets(
  node: WithDirectives,
  directive: string,
  argument: string,
): SelectionSetNode[] {
  return directiveArguments(node, directive, argument).map(value => {
    const [operation] = parse(`{ ${value} }`).definitions;
    return (operation as OperationDefinitionNode).selectionSet;
  });
}

function directiveArguments(node: WithDirectives, directive: string, argument: string): string[] {
  return (node.directives ?? [])
    .filter(d => d.name.value === directive)
    .flatMap(d => {
      const value = d.arguments?.find(arg => arg.name.value === argument)?.value;
      return value?.kind === Kind.STRING ? [value.value] : [];
    });
}

/** The names in a flat field set such as `name season`. */
function fieldNames(selectionSet: SelectionSetNode): string[] {
  return selectionSet.selections.map(selection => {
    if (selection.kind !== Kind.FIELD || selection.selectionSet) {
      throw new Error('Only flat field sets are supported here');
    }
    return selection.name.value;
  });
}

function topLevelNames(selectionSet: SelectionSetNode): string[] {
  return selectionSet.selections.flatMap(selection => {
    switch (selection.kind) {
      case Kind.FIELD:
        return [selection.name.value];
      case Kind.INLINE_FRAGMENT:
        return topLevelNames(selection.selectionSet);
      default:
        throw new Error('Named fragments are not allowed in field sets');
    }
  });
}

function namedType(type: TypeNode): string {
  return type.kind === Kind.NAMED_TYPE ? type.name.value : namedType(type.type);
}
