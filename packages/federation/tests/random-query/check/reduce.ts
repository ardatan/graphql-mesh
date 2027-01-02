import {
  getNamedType,
  Kind,
  parse,
  print,
  TypeInfo,
  visit,
  visitWithTypeInfo,
  type FragmentDefinitionNode,
  type GraphQLSchema,
  type OperationDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import { normalizeQuery, parseValid } from '../queries/generate.js';
import { DATA_SETS } from '../subgraphs/data.js';
import type { World } from '../subgraphs/world.js';
import { compare, type Problem } from './compare.js';

/** The smallest query found that still has a problem of the same kind with the same executor. */
export async function reduceQuery(world: World, query: string, problem: Problem): Promise<string> {
  const data = DATA_SETS.find(({ name }) => name === problem.data)!;
  const isWrong = async (candidate: string) => {
    const document = parseValid(world.publicSchema, candidate);
    if (!document) {
      return false;
    }
    const expected = await world.reference(document, data);
    const actual = await world.mesh(problem.executor, document, data);
    return compare(expected, actual)?.kind === problem.kind;
  };

  let current = normalizeQuery(query);
  const inlined = inlineFragments(current);
  if (await isWrong(inlined)) {
    current = inlined;
  }
  const tried = new Set([current]);
  for (let smaller: string | undefined = current; smaller;) {
    current = smaller;
    smaller = undefined;
    const candidates = [...smallerQueries(world.publicSchema, current)].filter(
      candidate => candidate.length < current.length && !tried.has(candidate),
    );
    for (const candidate of candidates.sort((a, b) => a.length - b.length)) {
      tried.add(candidate);
      if (await isWrong(candidate)) {
        smaller = candidate;
        break;
      }
    }
  }
  return current;
}

function inlineFragments(query: string): string {
  const document = parse(query, { noLocation: true });
  const fragments = new Map(
    document.definitions
      .filter((d): d is FragmentDefinitionNode => d.kind === Kind.FRAGMENT_DEFINITION)
      .map(d => [d.name.value, d]),
  );
  const inline = (selectionSet: SelectionSetNode): SelectionSetNode => ({
    ...selectionSet,
    selections: selectionSet.selections.map((selection): SelectionNode => {
      if (selection.kind === Kind.FRAGMENT_SPREAD) {
        const fragment = fragments.get(selection.name.value)!;
        return {
          kind: Kind.INLINE_FRAGMENT,
          typeCondition: fragment.typeCondition,
          directives: selection.directives,
          selectionSet: inline(fragment.selectionSet),
        };
      }
      return selection.selectionSet
        ? { ...selection, selectionSet: inline(selection.selectionSet) }
        : selection;
    }),
  });
  const operation = getOperation(document.definitions);
  return printOperation({ ...operation, selectionSet: inline(operation.selectionSet) });
}

/** Every query that is one step smaller. Some are not valid; the caller filters them. */
function* smallerQueries(schema: GraphQLSchema, query: string): Generator<string> {
  const document = parse(query, { noLocation: true });
  const operation = getOperation(document.definitions);
  const others = document.definitions.filter(d => d !== operation);
  const withRoot = (selectionSet: SelectionSetNode) =>
    printOperation({ ...operation, selectionSet }, others);

  // Start at a nested object instead, when a root field returns its type.
  const rootFields = Object.values(schema.getQueryType()!.getFields());
  const nested: { type: string; selectionSet: SelectionSetNode }[] = [];
  const typeInfo = new TypeInfo(schema);
  visit(
    operation,
    visitWithTypeInfo(typeInfo, {
      SelectionSet(selectionSet) {
        const type = typeInfo.getParentType();
        if (type && type !== schema.getQueryType()) {
          nested.push({ type: type.name, selectionSet });
        }
      },
    }),
  );
  for (const { type, selectionSet } of nested) {
    for (const field of rootFields) {
      const args = field.args.filter(arg => arg.type.toString() === 'ID!');
      if (getNamedType(field.type).name === type) {
        const root = parse(
          `{ ${field.name}${args.length ? `(${args.map(a => `${a.name}: "one"`)})` : ''} { id } }`,
          { noLocation: true },
        ).definitions[0] as OperationDefinitionNode;
        const [selection] = root.selectionSet.selections;
        yield withRoot({
          kind: Kind.SELECTION_SET,
          selections: [{ ...selection, selectionSet } as SelectionNode],
        });
      }
    }
  }

  function* edits(selectionSet: SelectionSetNode): Generator<SelectionSetNode> {
    const { selections } = selectionSet;
    for (const [i, selection] of selections.entries()) {
      const replace = (...by: SelectionNode[]): SelectionSetNode => ({
        ...selectionSet,
        selections: [...selections.slice(0, i), ...by, ...selections.slice(i + 1)],
      });
      if (selections.length > 1) {
        yield replace();
      }
      if (selection.directives?.length) {
        yield replace({ ...selection, directives: [] });
      }
      if (selection.kind === Kind.FIELD) {
        if (selection.alias) {
          yield replace({ ...selection, alias: undefined });
        }
        for (const arg of selection.arguments ?? []) {
          yield replace({ ...selection, arguments: selection.arguments!.filter(a => a !== arg) });
        }
      }
      if (selection.kind !== Kind.FRAGMENT_SPREAD && selection.selectionSet) {
        yield replace(...selection.selectionSet.selections);
        for (const edited of edits(selection.selectionSet)) {
          yield replace({ ...selection, selectionSet: edited });
        }
      }
    }
  }
  for (const selectionSet of edits(operation.selectionSet)) {
    yield withRoot(selectionSet);
  }
}

function getOperation(definitions: readonly unknown[]): OperationDefinitionNode {
  return (definitions as { kind: string }[]).find(
    d => d.kind === Kind.OPERATION_DEFINITION,
  ) as OperationDefinitionNode;
}

/** Prints the operation without the variables that it no longer uses. */
function printOperation(
  operation: OperationDefinitionNode,
  others: readonly { kind: string }[] = [],
): string {
  const body = [{ ...operation, variableDefinitions: [] }, ...others].map(d => print(d as any));
  const variableDefinitions = operation.variableDefinitions?.filter(({ variable }) =>
    body.some(text => new RegExp(`\\$${variable.name.value}\\b`).test(text)),
  );
  return normalizeQuery(
    [print({ ...operation, variableDefinitions }), ...others.map(d => print(d as any))].join('\n'),
  );
}
