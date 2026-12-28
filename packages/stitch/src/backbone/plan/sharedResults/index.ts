import { getNamedType, isAbstractType } from 'graphql';
import { getRootTypeMap } from '@graphql-tools/utils';
import type {
  PathSegment,
  PlanDraftNode,
  StitchBatchAlias,
  StitchReuseSelection,
} from '../../types.js';
import { stampOperation, type PlanCtx } from '../resolveTo/deps.js';
import {
  collectNestedKeys,
  collectWriters,
  forEachNode,
  rootFieldsOf,
  writesBelow,
  type FetchNode,
} from './writers.js';

type Source = { owner: object; path: PathSegment[] };

type Target = {
  owner: FetchNode | StitchBatchAlias;
  typeName: string;
  paths: PathSegment[][];
  keys: Set<string>;
  reuseFrom: readonly string[] | undefined;
};

function push<K>(map: Map<K, Source[]>, key: K, source: Source): void {
  const list = map.get(key);
  if (list) {
    list.push(source);
  } else {
    map.set(key, [source]);
  }
}

function idsOf(node: { id?: string; completesIds?: string[] }): readonly string[] {
  const ids = node.completesIds ?? [];
  return node.id == null || ids.includes(node.id) ? ids : [node.id, ...ids];
}

/**
 * Marks the entity fetches whose nested results cannot be shared by parents with the same key,
 * because other nodes write different fields below those parents. Reused nested results are copied
 * for the same reason.
 */
export function stampSharedResults(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  const fragments = planCtx.fragments;
  const rootFields = getRootTypeMap(planCtx.schema)
    .get(stampOperation(planCtx).operation)
    ?.getFields();
  const targets: Target[] = [];
  const byType = new Map<string, Source[]>();
  const byId = new Map<string, Source[]>();
  const addSource = (typeName: string, ids: readonly string[], source: Source) => {
    push(byType, typeName, source);
    for (const id of ids) {
      push(byId, id, source);
    }
  };
  const addTarget = (
    owner: FetchNode | StitchBatchAlias,
    typeName: string,
    ids: readonly string[],
    reuseFrom: readonly string[] | undefined,
  ) => {
    const paths = owner.flattenPaths ?? [];
    for (const path of paths) {
      addSource(typeName, ids, { owner, path });
    }
    const keys = collectNestedKeys(owner.selectionSet, fragments, new Set());
    if (paths.length && keys.size) {
      targets.push({ owner, typeName, paths, keys, reuseFrom });
    }
  };
  forEachNode(root, node => {
    if (node.kind === 'Fetch' && node.resolveToWrite == null) {
      const ids = idsOf(node);
      if (node.rootField != null) {
        for (const field of rootFieldsOf(node)) {
          const type = rootFields?.[field.name.value]?.type;
          if (type == null) {
            continue;
          }
          const named = getNamedType(type);
          const source = { owner: node, path: [field.alias?.value ?? field.name.value] };
          addSource(named.name, ids, source);
          if (isAbstractType(named)) {
            for (const possible of planCtx.schema.getPossibleTypes(named)) {
              push(byType, possible.name, source);
            }
          }
        }
      } else if (node.entityTypeName != null) {
        addTarget(node, node.entityTypeName, ids, node.reuseFrom);
      }
    } else if (node.kind === 'BatchFetch' && node.resolveToBatch == null) {
      const ids = idsOf(node);
      for (const alias of node.aliases) {
        addTarget(alias, alias.entityTypeName, ids, node.reuseFrom);
      }
    }
  });
  if (!targets.length) {
    return root;
  }

  const writers = collectWriters(root);
  const stamps = new Map<object, { sharedResultGroups?: readonly number[] }>();
  for (const { owner, typeName, paths, keys, reuseFrom } of targets) {
    const writes = paths.map(path => writesBelow(owner, path, keys, writers, fragments));
    if (writes.some(write => write.perParent)) {
      stamps.set(owner, { sharedResultGroups: [] });
      continue;
    }
    const ids = new Map<string, number>();
    const groups = writes.map(({ signature }) => {
      let group = ids.get(signature);
      if (group == null) {
        group = ids.size;
        ids.set(signature, group);
      }
      return group;
    });
    if (ids.size > 1) {
      stamps.set(owner, { sharedResultGroups: groups });
      continue;
    }
    const signature = writes[0]!.signature;
    const differs = (source: Source) => {
      if (source.owner === owner) {
        return false;
      }
      const other = writesBelow(owner, source.path, keys, writers, fragments, source.owner);
      return other.perParent || other.signature !== signature;
    };
    if (byType.get(typeName)?.some(differs) || reuseFrom?.some(id => byId.get(id)?.some(differs))) {
      stamps.set(owner, {});
    }
  }
  if (!stamps.size) {
    return root;
  }

  const stamp = <T extends { reuseSelection?: StitchReuseSelection }>(target: T): T => {
    const found = stamps.get(target);
    if (found == null) {
      return target;
    }
    return {
      ...target,
      ...found,
      reuseSelection: target.reuseSelection && { ...target.reuseSelection, copyNested: true },
    };
  };
  const walk = (node: PlanDraftNode): PlanDraftNode => {
    if (node.kind === 'Sequence' || node.kind === 'Parallel') {
      return { ...node, nodes: node.nodes.map(walk) };
    }
    if (node.kind === 'Condition') {
      return {
        ...node,
        ifClause: node.ifClause ? walk(node.ifClause) : undefined,
        elseClause: node.elseClause ? walk(node.elseClause) : undefined,
      };
    }
    const next = node.continue ? walk(node.continue) : undefined;
    if (node.kind === 'Fetch') {
      const stamped = stamp(node);
      return next ? { ...stamped, continue: next } : stamped;
    }
    if (node.kind === 'BatchFetch') {
      return { ...node, aliases: node.aliases.map(stamp), ...(next ? { continue: next } : {}) };
    }
    return next ? { ...node, continue: next } : node;
  };
  return walk(root);
}
