import {
  Kind,
  type FieldNode,
  type FragmentDefinitionNode,
  type SelectionNode,
  type SelectionSetNode,
} from 'graphql';
import type { PathSegment, PlanDraftNode } from '../../types.js';
import { selectionCovers } from '../optimize/annotateCore.js';
import { RESOLVE_TO_RSS_ALIAS_PREFIX } from '../resolveTo/config.js';
import {
  planFieldNodesByField,
  type FieldNodesByFieldTable,
  type PlanCtx,
} from '../resolveTo/deps.js';
import { fieldsConflict, responseNameOf } from './conflicts.js';
import { fragmentConditionCoversType } from './responseKeys.js';

type Fragments = Record<string, FragmentDefinitionNode>;
type Remaps = Record<string, string>;
type Producer = { paths: PathSegment[][]; selectionSet: SelectionSetNode };

function collectPlanNodes(node: PlanDraftNode, out: PlanDraftNode[]) {
  out.push(node);
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    for (const child of node.nodes) {
      collectPlanNodes(child, out);
    }
  } else if (node.kind === 'Condition') {
    if (node.ifClause) {
      collectPlanNodes(node.ifClause, out);
    }
    if (node.elseClause) {
      collectPlanNodes(node.elseClause, out);
    }
  }
  if ('continue' in node && node.continue) {
    collectPlanNodes(node.continue, out);
  }
}

function fieldNamesIn(selectionSet: SelectionSetNode, into: Set<string> = new Set()) {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      into.add(sel.name.value);
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      fieldNamesIn(sel.selectionSet, into);
    }
  }
  return into;
}

function isPrefix(prefix: PathSegment[], path: PathSegment[]): boolean {
  return prefix.length <= path.length && prefix.every((seg, i) => seg === path[i]);
}

type ConditionedField = { field: FieldNode; condition: string | undefined };

/** Field selections at `path` inside `selectionSet`, including those inside fragments. */
function selectionsAt(
  selectionSet: SelectionSetNode,
  path: PathSegment[],
  fragments: Fragments,
): ConditionedField[] {
  let sets: Array<{ set: SelectionSetNode; condition: string | undefined }> = [
    { set: selectionSet, condition: undefined },
  ];
  for (const seg of path) {
    const next: Array<{ set: SelectionSetNode; condition: string | undefined }> = [];
    const visit = (selections: readonly SelectionNode[], condition: string | undefined) => {
      for (const sel of selections) {
        if (sel.kind === Kind.FIELD) {
          if ((sel.alias?.value ?? sel.name.value) === seg && sel.selectionSet) {
            next.push({ set: sel.selectionSet, condition });
          }
        } else if (sel.kind === Kind.INLINE_FRAGMENT) {
          visit(sel.selectionSet.selections, sel.typeCondition?.name.value ?? condition);
        } else {
          const fragment = fragments[sel.name.value];
          if (fragment) {
            visit(
              fragment.selectionSet.selections,
              fragment.typeCondition?.name.value ?? condition,
            );
          }
        }
      }
    };
    for (const entry of sets) {
      visit(entry.set.selections, entry.condition);
    }
    sets = next;
  }
  const fields: ConditionedField[] = [];
  const visit = (selections: readonly SelectionNode[], condition: string | undefined) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        fields.push({ field: sel, condition });
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        visit(sel.selectionSet.selections, sel.typeCondition?.name.value ?? condition);
      } else {
        const fragment = fragments[sel.name.value];
        if (fragment) {
          visit(fragment.selectionSet.selections, fragment.typeCondition?.name.value ?? condition);
        }
      }
    }
  };
  for (const entry of sets) {
    visit(entry.set.selections, entry.condition);
  }
  return fields;
}

function supplies(field: FieldNode, dep: FieldNode, planCtx: PlanCtx): boolean {
  return (
    field.name.value === dep.name.value &&
    !fieldsConflict(
      { ...field, alias: undefined },
      { ...dep, alias: undefined },
      planCtx.schema,
      planCtx.fragments,
    ) &&
    (!dep.selectionSet ||
      (!!field.selectionSet && selectionCovers(field.selectionSet, dep.selectionSet)))
  );
}

/**
 * One response name that holds the same requirement. The name the callback expects wins,
 * then an alias the planner allocated for the requirement, then any other equivalent alias.
 */
function chosenName(names: ReadonlySet<string>, expected: string): string {
  if (names.has(expected)) {
    return expected;
  }
  const isolated = [...names].filter(name => name.startsWith(RESOLVE_TO_RSS_ALIAS_PREFIX)).sort();
  return isolated[0] ?? [...names].sort()[0]!;
}

/**
 * Response names under which producers of `path` fetch `dep`, for the types this fetch
 * can return. Equivalent aliases of the same requirement do not cancel the mapping.
 */
function suppliedAs(
  producers: Producer[],
  path: PathSegment[],
  dep: FieldNode,
  planCtx: PlanCtx,
  typeName: string,
  expected: string,
): { shared?: string; byType?: Record<string, string> } {
  const names = new Map<string | undefined, Set<string>>();
  for (const producer of producers) {
    for (const producerPath of producer.paths) {
      if (!isPrefix(producerPath, path)) {
        continue;
      }
      const fields = selectionsAt(
        producer.selectionSet,
        path.slice(producerPath.length),
        planCtx.fragments,
      );
      for (const { field, condition } of fields) {
        if (
          condition != null &&
          !fragmentConditionCoversType(condition, typeName, planCtx.schema) &&
          !fragmentConditionCoversType(typeName, condition, planCtx.schema)
        ) {
          continue;
        }
        if (!supplies(field, dep, planCtx)) {
          continue;
        }
        let set = names.get(condition);
        if (!set) {
          set = new Set();
          names.set(condition, set);
        }
        set.add(responseNameOf(field));
      }
    }
  }
  if (names.size === 0) {
    return {};
  }
  const chosen = new Map<string | undefined, string>();
  for (const [condition, set] of names) {
    chosen.set(condition, chosenName(set, expected));
  }
  const unique = new Set(chosen.values());
  if (unique.size === 1) {
    return { shared: [...unique][0] };
  }
  const byType: Record<string, string> = Object.create(null);
  const open = chosen.get(undefined);
  for (const [condition, name] of chosen) {
    if (condition != null) {
      byType[condition] = name;
    }
  }
  return open != null ? { shared: open, byType } : { byType };
}

function depsOf(planCtx: PlanCtx, typeName: string, fieldName: string): FieldNode[] {
  const base = planCtx.stitchingInfo.fieldNodesByField as FieldNodesByFieldTable | undefined;
  return (
    base?.[typeName]?.[fieldName] ??
    planCtx.fieldNodesByFieldOverlay[typeName]?.[fieldName] ??
    planFieldNodesByField(planCtx)?.[typeName]?.[fieldName] ??
    []
  );
}

/** Name the merge callback reads. An isolated overlay entry still stands for this name. */
function expectedName(dep: FieldNode, table: Remaps | undefined): string {
  const name = responseNameOf(dep);
  if (!table) {
    return name;
  }
  if (table[name] != null) {
    return name;
  }
  for (const [from, to] of Object.entries(table)) {
    if (to === name) {
      return from;
    }
  }
  return name;
}

type PathRemaps = { remaps?: Remaps; byType?: Record<string, Remaps> };

function remapsOnPath(
  planCtx: PlanCtx,
  producers: Producer[],
  typeName: string,
  selectionSet: SelectionSetNode,
  path: PathSegment[],
): PathRemaps {
  const remaps: Remaps = Object.create(null);
  const byType: Record<string, Remaps> = Object.create(null);
  const ambiguous = new Set<string>();
  const ambiguousByType = new Map<string, Set<string>>();
  const seenShared = new Map<string, string>();
  const seenByType = new Map<string, Map<string, string>>();
  const note = (
    expected: string,
    supplied: string,
    into: Remaps,
    seen: Map<string, string>,
    drop: Set<string>,
  ) => {
    const previous = seen.get(expected);
    if (previous != null && previous !== supplied) {
      drop.add(expected);
    }
    seen.set(expected, supplied);
    if (supplied !== expected) {
      into[expected] = supplied;
    }
  };
  for (const fieldName of fieldNamesIn(selectionSet)) {
    const table = planCtx.resolveToRssRemaps.get(`${typeName}.${fieldName}`);
    for (const dep of depsOf(planCtx, typeName, fieldName)) {
      const expected = expectedName(dep, table);
      const supplied = suppliedAs(producers, path, dep, planCtx, typeName, expected);
      if (supplied.byType) {
        for (const [condition, name] of Object.entries(supplied.byType)) {
          byType[condition] ??= Object.create(null);
          let seen = seenByType.get(condition);
          if (!seen) {
            seen = new Map();
            seenByType.set(condition, seen);
          }
          let drop = ambiguousByType.get(condition);
          if (!drop) {
            drop = new Set();
            ambiguousByType.set(condition, drop);
          }
          note(expected, name, byType[condition]!, seen, drop);
        }
      }
      const name = supplied.shared ?? (supplied.byType ? undefined : expected);
      if (name != null) {
        note(expected, name, remaps, seenShared, ambiguous);
      }
    }
  }
  for (const name of ambiguous) {
    delete remaps[name];
  }
  for (const [condition, names] of ambiguousByType) {
    for (const name of names) {
      delete byType[condition]?.[name];
    }
  }
  const typed = Object.fromEntries(
    Object.entries(byType).filter(([, value]) => Object.keys(value).length),
  );
  return {
    remaps: Object.keys(remaps).length ? remaps : undefined,
    byType: Object.keys(typed).length ? typed : undefined,
  };
}

function globalRemaps(
  planCtx: PlanCtx,
  typeName: string,
  selectionSet: SelectionSetNode,
): Remaps | undefined {
  const remaps: Remaps = Object.create(null);
  const ambiguous = new Set<string>();
  for (const fieldName of fieldNamesIn(selectionSet)) {
    const own = planCtx.resolveToRssRemaps.get(`${typeName}.${fieldName}`);
    if (!own) {
      continue;
    }
    for (const [name, alias] of Object.entries(own)) {
      if (remaps[name] != null && remaps[name] !== alias) {
        ambiguous.add(name);
      }
      remaps[name] = alias;
    }
  }
  if (!Object.keys(remaps).length) {
    return undefined;
  }
  for (const fieldName of fieldNamesIn(selectionSet)) {
    const table = planCtx.resolveToRssRemaps.get(`${typeName}.${fieldName}`);
    for (const dep of depsOf(planCtx, typeName, fieldName)) {
      const name = expectedName(dep, table);
      if (remaps[name] != null && responseNameOf(dep) === name) {
        ambiguous.add(name);
      }
    }
  }
  for (const name of ambiguous) {
    delete remaps[name];
  }
  return Object.keys(remaps).length ? remaps : undefined;
}

type FetchRemaps = {
  shared?: Remaps;
  byType?: Record<string, Remaps>;
  byPath?: Array<[PathSegment[], PathRemaps]>;
};

function remapsFor(
  planCtx: PlanCtx,
  producers: Producer[],
  typeName: string,
  selectionSet: SelectionSetNode,
  paths: PathSegment[][],
): FetchRemaps | undefined {
  if (!paths.length) {
    const shared = globalRemaps(planCtx, typeName, selectionSet);
    return shared ? { shared } : undefined;
  }
  const byPath = paths.map(
    path =>
      [path, remapsOnPath(planCtx, producers, typeName, selectionSet, path)] as [
        PathSegment[],
        PathRemaps,
      ],
  );
  const first = JSON.stringify(byPath[0]![1]);
  if (byPath.every(([, remaps]) => JSON.stringify(remaps) === first)) {
    const only = byPath[0]![1];
    return only.remaps || only.byType ? { shared: only.remaps, byType: only.byType } : undefined;
  }
  return {
    byPath: byPath.filter(([, remaps]) => remaps.remaps != null || remaps.byType != null),
  };
}

function withRemaps<T extends object>(node: T, remaps: FetchRemaps | undefined): T {
  if (!remaps) {
    return node;
  }
  return {
    ...node,
    dependencyRemaps: remaps.shared,
    dependencyRemapsByType: remaps.byType,
    dependencyRemapsByPath: remaps.byPath,
    reuseSelection: undefined,
    prefetchDependsOn: undefined,
    prefetchFlattenPaths: undefined,
  };
}

/**
 * Let the merge callbacks of an entity fetch read requirements that were fetched under an
 * isolated alias by the names they expect. The alias can differ by response path, because
 * each producer chose its own. Reuse compares unmapped keys, so such fetches skip it.
 */
export function stampDependencyRemaps(root: PlanDraftNode, planCtx: PlanCtx): PlanDraftNode {
  if (!planCtx.resolveToRssRemaps.size) {
    return root;
  }
  const nodes: PlanDraftNode[] = [];
  collectPlanNodes(root, nodes);
  const producers: Producer[] = [];
  for (const node of nodes) {
    if (node.kind === 'Fetch' && node.flattenPaths?.length) {
      producers.push({ paths: node.flattenPaths, selectionSet: node.selectionSet });
    } else if (node.kind === 'Fetch' && !node.entityTypeName) {
      // A root fetch can omit flatten paths. Its nested selection lives on the root fields.
      const fields = node.rootFields?.length
        ? node.rootFields
        : node.rootField
          ? [node.rootField]
          : [];
      for (const field of fields) {
        if (field.selectionSet) {
          producers.push({
            paths: [[field.alias?.value ?? field.name.value]],
            selectionSet: field.selectionSet,
          });
        }
      }
    } else if (node.kind === 'BatchFetch') {
      for (const alias of node.aliases) {
        producers.push({ paths: alias.flattenPaths, selectionSet: alias.selectionSet });
      }
    }
  }
  const stamp = (node: PlanDraftNode): PlanDraftNode => {
    switch (node.kind) {
      case 'Sequence':
      case 'Parallel':
        return { kind: node.kind, nodes: node.nodes.map(stamp) };
      case 'Condition':
        return {
          ...node,
          ifClause: node.ifClause ? stamp(node.ifClause) : undefined,
          elseClause: node.elseClause ? stamp(node.elseClause) : undefined,
        };
      case 'Fetch': {
        const next = node.continue ? { ...node, continue: stamp(node.continue) } : node;
        return node.entityTypeName && !node.resolveToWrite
          ? withRemaps(
              next,
              remapsFor(
                planCtx,
                producers,
                node.entityTypeName,
                node.selectionSet,
                node.flattenPaths ?? [],
              ),
            )
          : next;
      }
      case 'BatchFetch':
        return {
          ...node,
          aliases: node.aliases.map(alias =>
            withRemaps(
              alias,
              remapsFor(
                planCtx,
                producers,
                alias.entityTypeName,
                alias.selectionSet,
                alias.flattenPaths,
              ),
            ),
          ),
          continue: node.continue ? stamp(node.continue) : undefined,
        };
      case 'Island':
      case 'Subscription':
        return node.continue ? { ...node, continue: stamp(node.continue) } : node;
      default:
        return node;
    }
  };
  return stamp(root);
}
