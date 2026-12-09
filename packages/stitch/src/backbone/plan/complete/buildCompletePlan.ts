import type {
  FieldNode,
  FragmentDefinitionNode,
  GraphQLSchema,
  OperationDefinitionNode,
} from 'graphql';
import type { StitchingInfo } from '@graphql-tools/delegate';
import { getDefinedRootType } from '@graphql-tools/utils';
import '../wireNestedPlanners.js';
import { buildPlanSchedule, collectExecutableHops, planHasCondition } from '../../planSchedule.js';
import { flattenPlanControlFlow } from '../../planShape.js';
import { preparePlanDocuments } from '../../preparePlanDocuments.js';
import {
  andRunIf,
  collectVariableDefaults,
  flattenConditionsToRunIf,
  isNeverRunIf,
  negateRunIf,
  neverRunIf,
  orRunIf,
  stampRunIf,
} from '../../runIf.js';
import type { StitchPlan, StitchPlanNode, StitchRunIf } from '../../types.js';
import { coalesceOverlappingParallelHops } from '../local/coalesce.js';
import { skipIncludeGateFromDirectives } from '../local/hopMetaMore.js';
import { annotateEntityReuse, annotateFetchDeps } from '../optimize/annotateCore.js';
import { directivesIdentity } from '../optimize/fetchKeys.js';
import {
  attachContextArgumentsToPlan,
  foldSameWaveSubgraphFetches,
  groupParallelBatchFetches,
} from '../optimize/foldCore.js';
import { optimizeStitchPlanNode } from '../optimize/optimizeCore.js';
import { coalesceSamePathEntityFields, packIndependentWaves } from '../optimize/packCore.js';
import { compressProductsIntoDeepWave, peelLeadingEntityFetches } from '../optimize/peelCore.js';
import { peelRootParallelHeads } from '../optimize/peelMore.js';
import { stripDependsOnCycles } from '../optimize/stripCycles.js';
import { planFieldNodesByField } from '../resolveTo/deps.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { planRootField } from '../root/planRootField.js';
import { fieldNodeKey } from '../selection/fieldNodeKey.js';
import { rootOccurrenceForMerge } from '../selection/gatedWrapMerge.js';
import { mergeFieldNodes } from '../selection/mergeFieldNodes.js';
import { isUnconditionallyOmittedBySkipInclude } from '../selection/skipIncludeDeep.js';
import {
  assignRunIfDeep,
  collectRootFieldNodesPreservingSkipInclude,
  stripOwnSkipIncludeDirectives,
  variablesForcingSkipIncludePresent,
} from './runIfRoot.js';

/**
 * Stamp root-field `@skip`/`@include` as `runIf` on every hop. Keeps the hop
 * set variable-independent so schedules cache and conditional entity hops can
 * BatchFetch together.
 */
export function wrapRootFieldWithRunIf(field: FieldNode, plan: StitchPlanNode): StitchPlanNode {
  // Collect every @skip/@include (AND) — same-name gates with different
  // variables must all apply after flatten/stamp.
  const gate = skipIncludeGateFromDirectives(field.directives);
  if ('omit' in gate) {
    return { kind: 'Parallel', nodes: [] };
  }
  return stampRunIf(plan, gate.clauses);
}

/**
 * Same response-key root occurrences (`increment` under `$a` and `$b`) must
 * become one hop with OR of their gates — GraphQL collects them as one field.
 */
export function wrapRootOccurrencesWithOrRunIf(
  occurrences: FieldNode[],
  plan: StitchPlanNode,
): StitchPlanNode {
  let dnf: StitchRunIf | undefined;
  let sawGate = false;
  for (const field of occurrences) {
    const gate = skipIncludeGateFromDirectives(field.directives);
    if ('omit' in gate) {
      continue;
    }
    if (!gate.clauses.length) {
      // Unconditional occurrence → always run.
      return plan;
    }
    const group: StitchRunIf = [gate.clauses];
    dnf = !sawGate ? group : orRunIf(dnf, group);
    sawGate = true;
  }
  if (!sawGate) {
    return { kind: 'Parallel', nodes: [] };
  }
  return assignRunIfDeep(plan, dnf);
}

/**
 * OR of skip/include gates across occurrences.
 * `'always'` = ungated occurrence; `'omit'` = every occurrence unconditionally skipped.
 */
export function orOccurrenceGates(
  occurrences: readonly FieldNode[],
): StitchRunIf | 'always' | 'omit' {
  let dnf: StitchRunIf | undefined;
  let sawGate = false;
  for (const field of occurrences) {
    const gate = skipIncludeGateFromDirectives(field.directives);
    if ('omit' in gate) {
      continue;
    }
    if (!gate.clauses.length) {
      return 'always';
    }
    const group: StitchRunIf = [gate.clauses];
    dnf = !sawGate ? group : orRunIf(dnf, group);
    sawGate = true;
  }
  if (!sawGate) {
    return 'omit';
  }
  return dnf ?? 'omit';
}

/**
 * Mutation slot gate: run this contiguous group only when its own gate holds
 * and no earlier same-key occurrence was active (CollectFields first-active order).
 */
export function mutationSlotRunIf(
  contiguous: readonly FieldNode[],
  earlier: readonly FieldNode[],
): StitchRunIf | undefined | 'omit' {
  const cont = orOccurrenceGates(contiguous);
  if (cont === 'omit') {
    return 'omit';
  }
  const early = earlier.length ? orOccurrenceGates(earlier) : 'omit';
  if (early === 'always') {
    // An earlier ungated occurrence always wins CollectFields position.
    return neverRunIf();
  }
  if (cont === 'always') {
    if (early === 'omit') {
      return undefined;
    }
    return negateRunIf(early);
  }
  if (early === 'omit') {
    return cont;
  }
  return andRunIf(cont, negateRunIf(early));
}

export function buildCompletePlan(
  schema: GraphQLSchema,
  stitchingInfo: StitchingInfo,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
  variableValues: Record<string, any>,
  incompleteReasons: string[],
  planCtx: PlanCtx,
): StitchPlan {
  const rootNodes: StitchPlanNode[] = [];

  // One plan per document: `runIf` for `@skip`/`@include`. Include all
  // conditional selections while planning; subgraphs still see the directives.
  const planVars = variablesForcingSkipIncludePresent(operation, fragments, variableValues);
  planCtx.planVars = planVars;
  // Group by response key so `... @include(if: $a) { increment }` +
  // `... @include(if: $b) { increment }` is one hop with OR gates (queries),
  // or CollectFields-ordered mutation slots (first *active* occurrence).
  const rootFields: FieldNode[] = [];
  for (const fieldNode of collectRootFieldNodesPreservingSkipInclude(
    operation.selectionSet,
    fragments,
  )) {
    if (isUnconditionallyOmittedBySkipInclude(fieldNode)) {
      continue;
    }
    rootFields.push(fieldNode);
  }
  const rootKeyOf = (fieldNode: FieldNode): string => {
    const cleaned = stripOwnSkipIncludeDirectives(fieldNode);
    return fieldNode.name.value === '__schema' || fieldNode.name.value === '__type'
      ? `intro:${fieldNodeKey(cleaned)}:${directivesIdentity(cleaned.directives)}`
      : fieldNodeKey(cleaned);
  };
  const rootOccs = new Map<string, FieldNode[]>();
  for (const fieldNode of rootFields) {
    const key = rootKeyOf(fieldNode);
    const list = rootOccs.get(key);
    if (list) {
      list.push(fieldNode);
    } else {
      rootOccs.set(key, [fieldNode]);
    }
  }

  const buildMergedRootNode = (occurrences: FieldNode[]): StitchPlanNode => {
    const first = occurrences[0]!;
    let mergedCleaned = rootOccurrenceForMerge(first);
    for (let i = 1; i < occurrences.length; i++) {
      mergedCleaned = mergeFieldNodes(mergedCleaned, rootOccurrenceForMerge(occurrences[i]!));
    }
    if (first.name.value === '__schema' || first.name.value === '__type') {
      const rootType = getDefinedRootType(schema, operation.operation);
      return {
        kind: 'Island',
        parentTypeName: rootType.name,
        fieldNode: mergedCleaned,
      };
    }
    return planRootField(
      schema,
      stitchingInfo,
      operation,
      mergedCleaned,
      fragments,
      planCtx.planVars,
      planCtx,
      incompleteReasons,
    );
  };

  const planMergedRoot = (
    key: string,
    occurrences: FieldNode[],
    slotRunIf: StitchRunIf | undefined | 'omit',
  ) => {
    if (slotRunIf === 'omit' || (slotRunIf != null && isNeverRunIf(slotRunIf))) {
      return;
    }
    const planned = buildMergedRootNode(occurrences);
    if (slotRunIf === undefined || (Array.isArray(slotRunIf) && slotRunIf.length === 0)) {
      // Undefined / empty DNF = always for this slot.
      rootNodes.push(planned);
    } else {
      rootNodes.push(assignRunIfDeep(planned, slotRunIf));
    }
  };

  if (operation.operation === 'mutation') {
    // Contiguous same-key runs become Sequence slots. Non-contiguous repeats
    // get exclusion runIf so order follows the first *active* occurrence while
    // both-active still executes the field once (CollectFields merge).
    const scheduledCount = new Map<string, number>();
    let i = 0;
    while (i < rootFields.length) {
      const key = rootKeyOf(rootFields[i]!);
      let j = i;
      while (j + 1 < rootFields.length && rootKeyOf(rootFields[j + 1]!) === key) {
        j++;
      }
      const contiguous = rootFields.slice(i, j + 1);
      const allOccs = rootOccs.get(key)!;
      const already = scheduledCount.get(key) ?? 0;
      const earlier = allOccs.slice(0, already);
      // First slot: OR(contiguous). Later slots: contiguous ∧ ¬earlier so the
      // hop runs at the first *active* document position (CollectFields order).
      planMergedRoot(key, allOccs, mutationSlotRunIf(contiguous, earlier));
      scheduledCount.set(key, already + contiguous.length);
      i = j + 1;
    }
  } else {
    // Queries: coalesce all occurrences of a key at first-document position.
    const rootOrder: string[] = [];
    const seen = new Set<string>();
    for (const fieldNode of rootFields) {
      const key = rootKeyOf(fieldNode);
      if (!seen.has(key)) {
        seen.add(key);
        rootOrder.push(key);
      }
    }
    for (const key of rootOrder) {
      const occurrences = rootOccs.get(key)!;
      rootNodes.push(wrapRootOccurrencesWithOrRunIf(occurrences, buildMergedRootNode(occurrences)));
    }
  }

  if (!rootNodes.length && incompleteReasons.length === 0) {
    incompleteReasons.push('Empty operation plan');
  }

  // Mutations often share subgraph state (requestId counters); root fields must
  // run in document order. Queries/subscriptions can fan out in Parallel.
  const isMutation = operation.operation === 'mutation';
  const rootRaw: StitchPlanNode =
    rootNodes.length === 1
      ? rootNodes[0]!
      : {
          kind: isMutation ? 'Sequence' : 'Parallel',
          nodes: rootNodes,
        };

  // Post-root optimize/finalize passes share one bag signature so query-only
  // steps are conditional pushes and shared deps (stitchingInfo / planCtx / …)
  // ride the reduce instead of per-stage closures.
  type PlanPassBag = {
    node: StitchPlanNode;
    schema: GraphQLSchema;
    stitchingInfo: StitchingInfo;
    planCtx: PlanCtx;
    operation: OperationDefinitionNode;
    fragments: Record<string, FragmentDefinitionNode>;
    isMutation: boolean;
    rootType: ReturnType<typeof getDefinedRootType>;
    reservedVariableNames: ReadonlySet<string>;
  };
  type PlanTransform = (bag: PlanPassBag) => StitchPlanNode;
  const stages: PlanTransform[] = [
    // Flatten leftover Condition trees so both branches participate in
    // coalesce / BatchFetch with per-hop runIf (schedule stays cacheable).
    ({ node }) => flattenConditionsToRunIf(node),
    ({ node, stitchingInfo, planCtx }) => optimizeStitchPlanNode(node, stitchingInfo, planCtx),
    ({ node, stitchingInfo, planCtx }) =>
      coalesceSamePathEntityFields(node, stitchingInfo, planCtx),
    // Second optimize pass feeds pack (same as the previous nested call).
    ({ node, stitchingInfo, planCtx }) => optimizeStitchPlanNode(node, stitchingInfo, planCtx),
    ({ node, stitchingInfo, planCtx }) => packIndependentWaves(node, stitchingInfo, planCtx),
  ];
  if (!isMutation) {
    // Queries: peel/batch then continuous dataflow on dependsOn edges.
    // Mutations skip these and encode document order into dependsOn instead.
    stages.push(
      ({ node, stitchingInfo }) => peelRootParallelHeads(node, stitchingInfo),
      ({ node, stitchingInfo, planCtx }) => peelLeadingEntityFetches(node, stitchingInfo, planCtx),
      ({ node, stitchingInfo, planCtx }) =>
        compressProductsIntoDeepWave(node, stitchingInfo, planCtx),
      ({ node, stitchingInfo, planCtx }) => groupParallelBatchFetches(node, stitchingInfo, planCtx),
    );
  }
  stages.push(({ node, stitchingInfo, planCtx, fragments, isMutation }) =>
    annotateFetchDeps(node, stitchingInfo, {
      serializeSequences: isMutation,
      fragments,
      planCtx,
    }),
  );
  if (!isMutation) {
    // Entity reuse is always planned for queries; mutations skip at execute.
    stages.push(({ node }) => annotateEntityReuse(node));
    // Wave fold: same dependsOn wave + same subgraph → one BatchFetch
    // (or covering Fetch). Runs after reuse so reuse edges affect wave layers.
    stages.push(({ node, stitchingInfo, planCtx }) =>
      foldSameWaveSubgraphFetches(node, stitchingInfo, planCtx),
    );
  }
  stages.push(
    // Deep recursive entity graphs (many-plans) can leave mutual dependsOn
    // after fold; drop back-edges so the schedule stays a DAG.
    ({ node }) => stripDependsOnCycles(node),
    // Stamp Federation `@fromContext` rewrites onto entity hops before docs.
    ({ node, schema, stitchingInfo, operation, rootType, fragments, reservedVariableNames }) =>
      attachContextArgumentsToPlan(node, schema, stitchingInfo, {
        operation,
        rootType,
        fragments,
        reservedVariableNames,
      }),
    // Prebuild hop documents at plan time (queries + mutations). Root
    // @skip/@include use runIf; nested directives stay on the AST for subgraphs.
    ({ node, stitchingInfo, planCtx, operation, fragments }) =>
      preparePlanDocuments(node, {
        operation,
        fragments,
        fieldNodesByField: planFieldNodesByField(stitchingInfo, planCtx),
      }),
    // Final plan: no Sequence barriers — flat bag + dependsOn schedule.
    // Flatten can lift identical resolveTo BatchFetches from nested continues
    // into Parallel siblings; coalesce overlapping local hops again before
    // scheduling. Mutations keep post-deps slots separate (document-order
    // gates vs middle).
    ({ node, schema, isMutation }) =>
      coalesceOverlappingParallelHops(schema, flattenPlanControlFlow(node), {
        preserveMutationSlots: isMutation,
      }),
  );

  const root = stages.reduce<PlanPassBag>((bag, stage) => ({ ...bag, node: stage(bag) }), {
    node: rootRaw,
    schema,
    stitchingInfo,
    planCtx,
    operation,
    fragments,
    isMutation,
    rootType: getDefinedRootType(schema, operation.operation),
    reservedVariableNames: new Set(
      (operation.variableDefinitions ?? []).map(d => d.variable.name.value),
    ),
  }).node;
  let schedule: StitchPlan['schedule'];
  if (!planHasCondition(root)) {
    const hops = [];
    collectExecutableHops(root, hops, {});
    if (hops.length) {
      schedule = buildPlanSchedule(hops);
    }
  }
  // Same miss can be pushed from multiple planLocalFieldIsland entries; keep
  // plan.incompleteReasons unique so clients / executor messages stay readable.
  const uniqueIncompleteReasons = [...new Set(incompleteReasons)];
  return {
    operation,
    fragments,
    root,
    schedule,
    variableDefaults: collectVariableDefaults(operation, schema),
    incomplete: uniqueIncompleteReasons.length > 0,
    incompleteReasons: uniqueIncompleteReasons,
  };
}
