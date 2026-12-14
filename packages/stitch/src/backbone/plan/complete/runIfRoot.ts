import {
  Kind,
  type DirectiveNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type OperationDefinitionNode,
  type SelectionSetNode,
} from 'graphql';
import { andRunIf } from '../../runIf.js';
import type { QueryPlanBuildNode, StitchRunIf } from '../../types.js';
import { stampSkipIncludeOntoFields } from '../selection/skipIncludeStamp.js';

/**
 * Expand root selections without evaluating `@skip`/`@include` (runIf path).
 * Fragment spreads / inline fragments are flattened to field nodes, stamping
 * inherited fragment gates onto fields so `wrapRootFieldWithRunIf` sees them.
 */
export function collectRootFieldNodesPreservingSkipInclude(
  selectionSet: SelectionSetNode,
  fragments: Record<string, FragmentDefinitionNode>,
  inheritedGates?: readonly DirectiveNode[],
): FieldNode[] {
  const out: FieldNode[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      out.push(
        ...(inheritedGates?.length ? stampSkipIncludeOntoFields([sel], inheritedGates) : [sel]),
      );
      continue;
    }
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      const gates = [...(inheritedGates ?? []), ...(sel.directives ?? [])];
      out.push(...collectRootFieldNodesPreservingSkipInclude(sel.selectionSet, fragments, gates));
      continue;
    }
    if (sel.kind === Kind.FRAGMENT_SPREAD) {
      const frag = fragments[sel.name.value];
      if (frag) {
        const gates = [
          ...(inheritedGates ?? []),
          ...(frag.directives ?? []),
          ...(sel.directives ?? []),
        ];
        out.push(
          ...collectRootFieldNodesPreservingSkipInclude(frag.selectionSet, fragments, gates),
        );
      }
    }
  }
  return out;
}

/** Variable name for `@skip(if: $v)` / `@include(if: $v)`, else null. */
export function skipIncludeVariableName(
  field: FieldNode,
  directiveName: 'skip' | 'include',
): string | null {
  const dir = field.directives?.find(d => d.name.value === directiveName);
  const arg = dir?.arguments?.find(a => a.name.value === 'if');
  if (!arg) {
    return null;
  }
  if (arg.value.kind === Kind.VARIABLE) {
    return arg.value.name.value;
  }
  return null;
}

/** Strip only this field's skip/include; keep nested directives for subgraphs. */
export function stripOwnSkipIncludeDirectives(field: FieldNode): FieldNode {
  const directives = field.directives?.filter(
    d => d.name.value !== 'skip' && d.name.value !== 'include',
  );
  return {
    ...field,
    directives: directives?.length ? directives : undefined,
  };
}

/**
 * AND `runIf` onto every node (and BatchFetch aliases). Nested Island/node gates
 * (e.g. `badge @include($inner)` under `viewer @include($outer)`) must stay —
 * replacing would drop `$inner` and run the node whenever `$outer` alone is true.
 */
export function assignRunIfDeep(
  node: QueryPlanBuildNode,
  runIf: StitchRunIf | undefined,
): QueryPlanBuildNode {
  if (node.kind === 'FetchNode') {
    return {
      ...node,
      runIf: andRunIf(node.runIf, runIf),
      continue: node.continue ? assignRunIfDeep(node.continue, runIf) : undefined,
    };
  }
  if (node.kind === 'BatchFetchNode') {
    return {
      ...node,
      runIf: andRunIf(node.runIf, runIf),
      aliases: node.aliases.map(a => ({
        ...a,
        runIf: andRunIf(a.runIf, runIf),
      })),
      continue: node.continue ? assignRunIfDeep(node.continue, runIf) : undefined,
    };
  }
  if (node.kind === 'IslandNode') {
    return {
      ...node,
      runIf: andRunIf(node.runIf, runIf),
      continue: node.continue ? assignRunIfDeep(node.continue, runIf) : undefined,
    };
  }
  if (node.kind === 'SubscriptionNode') {
    return {
      ...node,
      continue: node.continue ? assignRunIfDeep(node.continue, runIf) : undefined,
    };
  }
  if (node.kind === 'ConditionNode') {
    return {
      ...node,
      ifClause: node.ifClause ? assignRunIfDeep(node.ifClause, runIf) : undefined,
      elseClause: node.elseClause ? assignRunIfDeep(node.elseClause, runIf) : undefined,
    };
  }
  if (node.kind === 'Sequence' || node.kind === 'Parallel') {
    return { kind: node.kind, nodes: node.nodes.map(n => assignRunIfDeep(n, runIf)) };
  }
  return node;
}

/**
 * Plan-time vars that keep every `@skip`/`@include` selection present so one
 * document plan covers all runtime maps. Nested directives stay on the AST and
 * are evaluated by the subgraph (or by runIf at roots).
 */
export function variablesForcingSkipIncludePresent(
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
): Record<string, any> {
  const forced = { ...variableValues };
  const includeVars = new Set<string>();
  const skipVars = new Set<string>();
  const visitDirectives = (directives: readonly DirectiveNode[] | undefined) => {
    for (const dir of directives ?? []) {
      if (dir.name.value !== 'skip' && dir.name.value !== 'include') {
        continue;
      }
      const arg = dir.arguments?.find(a => a.name.value === 'if');
      if (arg?.value.kind !== Kind.VARIABLE) {
        continue;
      }
      const name = arg.value.name.value;
      if (dir.name.value === 'include') {
        includeVars.add(name);
      } else {
        skipVars.add(name);
      }
    }
  };
  const visitSet = (selectionSet: SelectionSetNode) => {
    for (const sel of selectionSet.selections) {
      if (sel.kind === Kind.FIELD || sel.kind === Kind.INLINE_FRAGMENT) {
        visitDirectives(sel.directives);
        if (sel.selectionSet) {
          visitSet(sel.selectionSet);
        }
      } else if (sel.kind === Kind.FRAGMENT_SPREAD) {
        // Spread `@include(if: $a)` must force $a — body alone has no gate.
        visitDirectives(sel.directives);
        const frag = fragments[sel.name.value];
        if (frag) {
          visitDirectives(frag.directives);
          visitSet(frag.selectionSet);
        }
      }
    }
  };
  visitSet(operation.selectionSet);
  // @skip(if: $v) present when $v is false; @include when $v is true.
  // Same variable on both (query-14 `$title`) cannot force both branches —
  // leave unset; DPB planning strips skip/include (stripSkipIncludeDeep).
  for (const name of includeVars) {
    if (skipVars.has(name)) {
      continue;
    }
    forced[name] = true;
  }
  for (const name of skipVars) {
    if (includeVars.has(name)) {
      continue;
    }
    forced[name] = false;
  }
  return forced;
}
