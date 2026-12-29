import { Kind, type FieldNode, type SelectionSetNode } from 'graphql';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';

export type Fragments = PlanCtx['fragments'];
export type FetchNode = Extract<PlanDraftNode, { kind: 'Fetch' }>;

/** One place where a plan node writes fields into the result. */
export type Writer = {
  id: number;
  owner: object;
  path: PathSegment[];
  selectionSet: SelectionSetNode | undefined;
  /** The node can write any nested field. */
  opaque: boolean;
  /** The written values can differ between paths. */
  perPath: boolean;
};

export function collectNestedKeys(
  selectionSet: SelectionSetNode | undefined,
  fragments: Fragments,
  keys: Set<string>,
  seen?: Set<string>,
): Set<string> {
  if (selectionSet == null) {
    return keys;
  }
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.selectionSet != null) {
        keys.add(sel.alias?.value ?? sel.name.value);
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      seen ??= new Set();
      collectNestedKeys(sel.selectionSet, fragments, keys, seen);
    } else {
      seen ??= new Set();
      const name = sel.name.value;
      if (!seen.has(name)) {
        seen.add(name);
        collectNestedKeys(fragments[name]?.selectionSet, fragments, keys, seen);
      }
    }
  }
  return keys;
}

/** Whether `selectionSet` selects any of `keys` below the object at `path[index..]`. */
function selectsBelow(
  selectionSet: SelectionSetNode | undefined,
  path: readonly PathSegment[],
  index: number,
  keys: ReadonlySet<string>,
  fragments: Fragments,
  seen?: Set<string>,
): boolean {
  if (selectionSet == null) {
    return false;
  }
  while (index < path.length && typeof path[index] === 'number') {
    index++;
  }
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.selectionSet == null) {
        continue;
      }
      const key = sel.alias?.value ?? sel.name.value;
      if (index === path.length) {
        if (keys.has(key)) {
          return true;
        }
      } else if (
        key === path[index] &&
        selectsBelow(sel.selectionSet, path, index + 1, keys, fragments)
      ) {
        return true;
      }
      continue;
    }
    seen ??= new Set();
    let inner: SelectionSetNode | undefined;
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      inner = sel.selectionSet;
    } else {
      const name = sel.name.value;
      if (seen.has(name)) {
        continue;
      }
      seen.add(name);
      inner = fragments[name]?.selectionSet;
    }
    if (selectsBelow(inner, path, index, keys, fragments, seen)) {
      return true;
    }
  }
  return false;
}

export function forEachNode(node: PlanDraftNode, visit: (node: PlanDraftNode) => void): void {
  visit(node);
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      forEachNode(child, visit);
    }
  } else if (node.kind === 'Condition') {
    if (node.ifClause) {
      forEachNode(node.ifClause, visit);
    }
    if (node.elseClause) {
      forEachNode(node.elseClause, visit);
    }
  } else if (node.continue) {
    forEachNode(node.continue, visit);
  }
}

export function rootFieldsOf(node: FetchNode): readonly FieldNode[] {
  return node.rootFields?.length ? node.rootFields : node.rootField ? [node.rootField] : [];
}

export function collectWriters(root: PlanDraftNode): Map<PathSegment, Writer[]> {
  const byRoot = new Map<PathSegment, Writer[]>();
  let id = 0;
  const add = (
    owner: object,
    paths: readonly PathSegment[][] | undefined,
    selectionSet: SelectionSetNode | undefined,
    perPath: boolean,
    child?: string,
    opaque = false,
  ) => {
    id++;
    for (const at of paths ?? []) {
      const path = child == null ? at : [...at, child];
      if (!path.length) {
        continue;
      }
      const writer = { id, owner, path, selectionSet, perPath, opaque };
      const list = byRoot.get(path[0]!);
      if (list) {
        list.push(writer);
      } else {
        byRoot.set(path[0]!, [writer]);
      }
    }
  };
  forEachNode(root, node => {
    if (node.kind === 'Fetch') {
      if (node.resolveToWrite != null) {
        add(node, node.flattenPaths, undefined, true, node.resolveToWrite.responseKey, true);
      } else if (node.rootField != null) {
        for (const field of rootFieldsOf(node)) {
          add(node, [[field.alias?.value ?? field.name.value]], field.selectionSet, false);
        }
      } else {
        add(node, node.flattenPaths, node.selectionSet, (node.contextArguments?.length ?? 0) > 0);
      }
    } else if (node.kind === 'BatchFetch') {
      for (const alias of node.aliases) {
        if (node.resolveToBatch != null) {
          add(alias, alias.flattenPaths, undefined, true, node.resolveToBatch.responseKey, true);
        } else {
          add(
            alias,
            alias.flattenPaths,
            alias.selectionSet,
            (alias.contextArguments?.length ?? 0) > 0 || (node.contextArguments?.length ?? 0) > 0,
          );
        }
      }
    } else if (node.kind === 'Island') {
      const key = node.fieldNode.alias?.value ?? node.fieldNode.name.value;
      if (node.flattenPaths?.length) {
        add(node, node.flattenPaths, node.fieldNode.selectionSet, true, key);
      } else {
        add(node, [[key]], node.fieldNode.selectionSet, false);
      }
    }
  });
  return byRoot;
}

function startsWith(path: readonly PathSegment[], prefix: readonly PathSegment[]): boolean {
  if (prefix.length > path.length) {
    return false;
  }
  for (let i = 0; i < prefix.length; i++) {
    if (path[i] !== prefix[i]) {
      return false;
    }
  }
  return true;
}

type Writes = { signature: string; perParent: boolean };

/** What other nodes write into the nested objects `keys` of the objects at `path`. */
export function writesBelow(
  owner: object,
  path: PathSegment[],
  keys: ReadonlySet<string>,
  writers: ReadonlyMap<PathSegment, Writer[]>,
  fragments: Fragments,
  source: object = owner,
): Writes {
  const parts: string[] = [];
  let perParent = false;
  for (const writer of writers.get(path[0]!) ?? []) {
    const at = writer.path;
    let part: string;
    if (at.length > path.length) {
      if (!startsWith(at, path)) {
        continue;
      }
      const suffix = at.slice(path.length);
      const head = suffix.find((segment): segment is string => typeof segment === 'string');
      if (head != null && !keys.has(head)) {
        continue;
      }
      if (suffix.some(segment => typeof segment === 'number')) {
        perParent = true;
      }
      part = `${writer.id}:${suffix.join('.')}`;
    } else {
      if (writer.owner === owner || writer.owner === source || !startsWith(path, at)) {
        continue;
      }
      if (!writer.opaque && !selectsBelow(writer.selectionSet, path, at.length, keys, fragments)) {
        continue;
      }
      part = `${writer.id}^${at.length}`;
    }
    parts.push(writer.perPath ? `${part}@${path.join('.')}` : part);
  }
  return { signature: parts.join('|'), perParent };
}
