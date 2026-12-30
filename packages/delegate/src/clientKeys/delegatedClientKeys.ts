import {
  Kind,
  type DefinitionNode,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLResolveInfo,
  type OperationDefinitionNode,
  type SelectionNode,
} from 'graphql';
import type { StitchingInfo } from '../types.js';
import { withClientErrorPaths as withClientErrorPathsImport } from './clientResponseKeys.js';
import {
  fieldSignature as fieldSignatureImport,
  findClientKeyClashes,
  isolateClientKeys,
  responseKeyOf as responseKeyOfImport,
  type ClientKeyClashes,
} from './isolateClientKeys.js';

// Capture live ESM bindings once (vitest / Vite module-runner export-getter tax).
const withClientErrorPaths = withClientErrorPathsImport;
const fieldSignature = fieldSignatureImport;
const responseKeyOf = responseKeyOfImport;

/** The parts of the resolve info that decide how an operation is executed. */
type OperationInfo = Pick<GraphQLResolveInfo, 'operation' | 'fragments'>;

const emptyFragments = {};
const delegatesByOperation = new WeakMap<OperationDefinitionNode, WeakMap<object, boolean>>();

function fragmentsIdentity(fragments: OperationInfo['fragments'] | undefined): object {
  return fragments ?? emptyFragments;
}

/**
 * True for operations whose fields are merged by the resolvers while they run:
 * subscriptions, and operations with `@defer` or `@stream`. Other operations are
 * planned before they run.
 */
export function isDelegatedOperation({ operation, fragments }: OperationInfo): boolean {
  if (operation == null) {
    return false;
  }
  if (operation.operation === 'subscription') {
    return true;
  }
  let byFragments = delegatesByOperation.get(operation);
  if (byFragments == null) {
    byFragments = new WeakMap();
    delegatesByOperation.set(operation, byFragments);
  }
  const fragmentKey = fragmentsIdentity(fragments);
  let delegates = byFragments.get(fragmentKey);
  if (delegates == null) {
    delegates =
      hasDeferOrStream(operation.selectionSet.selections) ||
      Object.values(fragments ?? {}).some(fragment =>
        hasDeferOrStream(fragment.selectionSet.selections),
      );
    byFragments.set(fragmentKey, delegates);
  }
  return delegates;
}

function hasDeferOrStream(selections: readonly SelectionNode[]): boolean {
  return selections.some(
    selection =>
      selection.directives?.some(({ name }) => name.value === 'defer' || name.value === 'stream') ||
      ('selectionSet' in selection &&
        selection.selectionSet != null &&
        hasDeferOrStream(selection.selectionSet.selections)),
  );
}

const clashesBySchema = new WeakMap<
  StitchingInfo,
  WeakMap<OperationDefinitionNode, WeakMap<object, ClientKeyClashes | null>>
>();

/**
 * Client fields of a delegated operation that are requested and stored under an
 * internal name, because Mesh needs their response name for a key or a
 * `@requires` field. The key keeps its own name, so everything that reads keys
 * from the merged object finds the right value.
 *
 * Null for most operations. Looked up once per operation.
 */
export function getDelegatedClientKeys(
  info: GraphQLResolveInfo | undefined,
): ClientKeyClashes | null {
  const stitchingInfo = info?.schema?.extensions?.stitchingInfo as StitchingInfo | undefined;
  if (info?.operation == null || stitchingInfo == null) {
    return null;
  }
  let byOperation = clashesBySchema.get(stitchingInfo);
  if (byOperation == null) {
    byOperation = new WeakMap();
    clashesBySchema.set(stitchingInfo, byOperation);
  }
  let byFragments = byOperation.get(info.operation);
  if (byFragments == null) {
    byFragments = new WeakMap();
    byOperation.set(info.operation, byFragments);
  }
  const fragmentKey = fragmentsIdentity(info.fragments);
  let clashes = byFragments.get(fragmentKey);
  if (clashes === undefined) {
    const found = isDelegatedOperation(info)
      ? findClientKeyClashes(info.schema, stitchingInfo, info.operation, info.fragments)
      : undefined;
    clashes = found?.internalKeys.size ? found : null;
    byFragments.set(fragmentKey, clashes);
  }
  return clashes;
}

const cacheKeys = new WeakMap<ClientKeyClashes, string>();

/**
 * Tells apart results of the same client selection that are stored under
 * different names, for caches that outlive one operation. Empty without a clash.
 */
export function getStoredKeysCacheKey(info: GraphQLResolveInfo | undefined): string {
  const clashes = getDelegatedClientKeys(info);
  if (clashes == null) {
    return '';
  }
  let cacheKey = cacheKeys.get(clashes);
  if (cacheKey == null) {
    cacheKey = JSON.stringify(
      Array.from(clashes.internalKeys, ([key, bySignature]) => [key, ...bySignature]),
    );
    cacheKeys.set(clashes, cacheKey);
  }
  return cacheKey;
}

/** Name under which a merged object has the value of a client field. */
export function storedKeyOf(node: FieldNode, clashes: ClientKeyClashes | null): string {
  const responseKey = responseKeyOf(node);
  return clashes?.internalKeys.get(responseKey)?.get(fieldSignature(node)) ?? responseKey;
}

/** {@link storedKeyOf} for the field that is being resolved. */
export function getStoredResponseKey(info: GraphQLResolveInfo): string {
  return storedKeyOf(info.fieldNodes[0]!, getDelegatedClientKeys(info));
}

/**
 * Whether a value missing under its stored name may be read by its field name,
 * which is how plain resolver data has it. Not when the client selects the field
 * with other arguments than Mesh does: the value there is the one Mesh asked for.
 */
export function canReadByFieldName(info: GraphQLResolveInfo, storedKey: string): boolean {
  const responseKey = responseKeyOf(info.fieldNodes[0]!);
  return storedKey === responseKey || responseKey !== info.fieldName;
}

/** Delegated document in which the clashing client fields have their internal names. */
export function isolateDelegatedDocument(
  document: DocumentNode,
  clashes: ClientKeyClashes,
): DocumentNode {
  const fragments: Record<string, FragmentDefinitionNode> = Object.create(null);
  for (const definition of document.definitions) {
    if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments[definition.name.value] = definition;
    }
  }
  return {
    ...document,
    definitions: document.definitions.flatMap((definition): DefinitionNode[] => {
      if (definition.kind === Kind.FRAGMENT_DEFINITION) {
        return [];
      }
      if (definition.kind !== Kind.OPERATION_DEFINITION) {
        return [definition];
      }
      const isolated = isolateClientKeys(clashes, definition, fragments);
      return [isolated.operation, ...Object.values(isolated.fragments)];
    }),
  };
}

/** Same error with the response names the client used in its path. */
export function toClientError<T extends Error>(error: T, clashes: ClientKeyClashes | null): T {
  return clashes == null
    ? error
    : (withClientErrorPaths([error], clashes.clientResponseKeys)[0] as T);
}

/** Path below a delegated object, with the names its values are stored under. */
export function toStoredPath(
  root: unknown,
  path: readonly (string | number)[],
  leafKey: string,
  clashes: ClientKeyClashes,
): readonly (string | number)[] {
  let current: any = root;
  return path.map((segment, index) => {
    let stored = segment;
    if (typeof segment === 'string') {
      if (index === path.length - 1) {
        stored = leafKey;
      } else {
        // Parents of the field are resolved already, so their value is there.
        for (const internalKey of clashes.internalKeys.get(segment)?.values() ?? []) {
          if (current != null && Object.hasOwn(current, internalKey)) {
            stored = internalKey;
          }
        }
      }
    }
    current = current?.[stored];
    return stored;
  });
}
