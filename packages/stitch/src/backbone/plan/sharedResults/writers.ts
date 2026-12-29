import { Kind, type FieldNode, type SelectionSetNode } from 'graphql';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import type { PlanCtx } from '../resolveTo/deps.js';

export type Fragments = PlanCtx['fragments'];
export type FetchNode = Extract<PlanDraftNode, { kind: 'Fetch' }>;

/** One place where a plan node writes fields into the result. */
export type Writer = {
  id: number;
  owner: object;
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

/** A writer below a result path, with the part of its path below that one. */
type Below = { writer: Writer; head: string | undefined; indexed: boolean; part: string };

/** The writers at one result path, and those at every path below it. */
export type WriterTree = {
  here: Writer[];
  below: Below[];
  children: Map<PathSegment, WriterTree>;
};

function writerTree(): WriterTree {
  return { here: [], below: [], children: new Map() };
}

export function collectWriters(root: PlanDraftNode): WriterTree {
  const tree = writerTree();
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
      const writer = { id, owner, selectionSet, perPath, opaque };
      const nodes: WriterTree[] = [];
      let node = tree;
      for (const segment of path) {
        let next = node.children.get(segment);
        if (next == null) {
          next = writerTree();
          node.children.set(segment, next);
        }
        node = next;
        nodes.push(node);
      }
      node.here.push(writer);
      let head: string | undefined;
      let indexed = false;
      let suffix = '';
      for (let i = path.length - 1; i > 0; i--) {
        const segment = path[i]!;
        if (typeof segment === 'number') {
          indexed = true;
        } else {
          head = segment;
        }
        suffix = suffix ? `${segment}.${suffix}` : String(segment);
        nodes[i - 1]!.below.push({ writer, head, indexed, part: `${id}:${suffix}` });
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
  return tree;
}

type Writes = { signature: string; perParent: boolean };

function append(signature: string, writer: Writer, part: string, path: PathSegment[]): string {
  const next = writer.perPath ? `${part}@${path.join('.')}` : part;
  return signature ? `${signature}|${next}` : next;
}

/** What other nodes write into the nested objects `keys` of the objects at `path`. */
export function writesBelow(
  owner: object,
  path: PathSegment[],
  keys: ReadonlySet<string>,
  writers: WriterTree,
  fragments: Fragments,
  source: object = owner,
): Writes {
  let signature = '';
  let perParent = false;
  let node: WriterTree | undefined = writers;
  for (let depth = 0; depth < path.length; depth++) {
    node = node.children.get(path[depth]!);
    if (node == null) {
      return { signature, perParent };
    }
    for (const writer of node.here) {
      if (writer.owner === owner || writer.owner === source) {
        continue;
      }
      const length = depth + 1;
      if (!writer.opaque && !selectsBelow(writer.selectionSet, path, length, keys, fragments)) {
        continue;
      }
      signature = append(signature, writer, `${writer.id}^${length}`, path);
    }
  }
  for (const { writer, head, indexed, part } of node.below) {
    if (head != null && !keys.has(head)) {
      continue;
    }
    if (indexed) {
      perParent = true;
    }
    signature = append(signature, writer, part, path);
  }
  return { signature, perParent };
}
