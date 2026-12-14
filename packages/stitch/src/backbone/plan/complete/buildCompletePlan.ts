import type { FieldNode } from 'graphql';
import { getDefinedRootType } from '@graphql-tools/utils';
import { compileStitchPlanProgram } from '../../compileProgram.js';
import { buildPlanSchedule, collectExecutableHops, planHasCondition } from '../../planSchedule.js';
import { preparePlanDocuments } from '../../preparePlanDocuments.js';
import { planAllowsInPlaceWireProjection } from '../../project/inPlaceWire.js';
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
import type { StitchPlan, StitchPlanNode, StitchPlanSchedule, StitchRunIf } from '../../types.js';
import { stampContextAliasTemplates } from '../context/aliasTemplate.js';
import { stampContextFetchDocuments } from '../context/document.js';
import { stampContextPathBinds } from '../context/pathBinds.js';
import { stampDelegatedDocuments } from '../delegate/document.js';
import { stampFinalizeRootFields } from '../finalize/rootFields.js';
import { stampHydratePrograms } from '../hydrate/program.js';
import { stampIslandIntrospectionDocuments } from '../island/introspection.js';
import { flattenAndCoalescePlanHops } from '../local/coalesce.js';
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
import { annotateEntityPrefetch } from '../optimize/prefetchCore.js';
import { stripDependsOnCycles } from '../optimize/stripCycles.js';
import { stampPublishRootFields } from '../publish/rootFields.js';
import type { PlanCtx } from '../resolveTo/deps.js';
import { buildEntityReusePlanIndex } from '../reuse/index.js';
import { planRootField } from '../root/planRootField.js';
import { fieldNodeKey } from '../selection/fieldNodeKey.js';
import { rootOccurrenceForMerge } from '../selection/gatedWrapMerge.js';
import { stampLeafKeyPrograms } from '../selection/leafKeys.js';
import { mergeFieldNodes } from '../selection/mergeFieldNodes.js';
import { stampReusePrograms } from '../selection/reuse.js';
import { isUnconditionallyOmittedBySkipInclude } from '../selection/skipIncludeDeep.js';
import { stampStitchKeyInjects } from '../selection/stitchKeys.js';
import { stampExecuteFacts } from '../stampExecuteFacts.js';
import {
  assignRunIfDeep,
  collectRootFieldNodesPreservingSkipInclude,
  stripOwnSkipIncludeDirectives,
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

/**
 * Finish a stitch plan from a fully populated {@link PlanCtx} (filled once in
 * {@link buildStitchPlan}). Does not mutate planCtx.
 */
export function buildCompletePlan(planCtx: PlanCtx): StitchPlan {
  const rootNodes: StitchPlanNode[] = [];

  // Group by response key so `... @include(if: $a) { increment }` +
  // `... @include(if: $b) { increment }` is one hop with OR gates (queries),
  // or CollectFields-ordered mutation slots (first *active* occurrence).
  const rootFields: FieldNode[] = [];
  for (const fieldNode of collectRootFieldNodesPreservingSkipInclude(
    planCtx.operation.selectionSet,
    planCtx.fragments,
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
      const rootType = getDefinedRootType(planCtx.schema, planCtx.operation.operation);
      return {
        kind: 'Island',
        parentTypeName: rootType.name,
        fieldNode: mergedCleaned,
      };
    }
    return planRootField(mergedCleaned, planCtx);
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

  if (planCtx.operation.operation === 'mutation') {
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

  if (!rootNodes.length && planCtx.incompleteReasons.size === 0) {
    planCtx.incompleteReasons.add('Empty operation plan');
  }

  // Mutations often share subgraph state (requestId counters); root fields must
  // run in document order. Queries/subscriptions can fan out in Parallel.
  const isMutation = planCtx.operation.operation === 'mutation';
  const rootRaw: StitchPlanNode =
    rootNodes.length === 1
      ? rootNodes[0]!
      : {
          kind: isMutation ? 'Sequence' : 'Parallel',
          nodes: rootNodes,
        };

  // Post-root passes share (node, planCtx); query-only steps are conditional.
  // Matching helpers are passed by ref.
  type PlanTransform = (node: StitchPlanNode, planCtx: PlanCtx) => StitchPlanNode;
  const stages: PlanTransform[] = [
    // Flatten leftover Condition trees so both branches participate in
    // coalesce / BatchFetch with per-hop runIf (schedule stays cacheable).
    flattenConditionsToRunIf,
    optimizeStitchPlanNode,
    coalesceSamePathEntityFields,
    // Second optimize pass feeds pack (same as the previous nested call).
    optimizeStitchPlanNode,
    packIndependentWaves,
  ];
  if (!isMutation) {
    // Queries: peel/batch then continuous dataflow on dependsOn edges.
    // Mutations skip these and encode document order into dependsOn instead.
    stages.push(
      peelRootParallelHeads,
      peelLeadingEntityFetches,
      compressProductsIntoDeepWave,
      groupParallelBatchFetches,
    );
  }
  // Mutations serialize Sequence siblings via dependsOn (from planCtx.operation).
  stages.push(annotateFetchDeps);
  if (!isMutation) {
    // Entity reuse is always planned for queries; mutations skip at execute.
    stages.push(annotateEntityReuse);
    // Wave fold: same dependsOn wave + same subgraph → one BatchFetch
    // (or covering Fetch). Runs after reuse so reuse edges affect wave layers.
    stages.push(foldSameWaveSubgraphFetches);
  }
  stages.push(
    // Deep recursive entity graphs (many-plans) can leave mutual dependsOn
    // after fold; drop back-edges so the schedule stays a DAG.
    stripDependsOnCycles,
    // After fold: leaf entity hops with mixed root+nested paths may prefetch
    // HTTP once root producers complete (reuse seeds nested wiring later).
    annotateEntityPrefetch,
    // Stamp Federation `@fromContext` rewrites onto entity hops before docs.
    attachContextArgumentsToPlan,
    // Prebuild hop documents at plan time (queries + mutations).
    preparePlanDocuments,
    // Final plan: flatten control-flow then coalesce overlapping local hops.
    flattenAndCoalescePlanHops,
  );

  const coalesced = stages.reduce<StitchPlanNode>((node, stage) => stage(node, planCtx), rootRaw);
  // Coalesce can rewrite Island and resolveTo field nodes. Context documents
  // use the final hop selection and the operation execute will see.
  const withFacts = stampExecuteFacts(coalesced, planCtx);
  const withDocuments = stampContextFetchDocuments(withFacts, planCtx.operation);
  const withBinds = stampContextPathBinds(withDocuments, planCtx.operation, planCtx.fragments);
  const withAliases = stampContextAliasTemplates(withBinds);
  const withLeaves = stampLeafKeyPrograms(withAliases);
  const withReuse = stampReusePrograms(withLeaves);
  const withKeys = stampStitchKeyInjects(withReuse, planCtx);
  const withIntrospection = stampIslandIntrospectionDocuments(withKeys, planCtx);
  const withDelegates = stampDelegatedDocuments(withIntrospection, planCtx);
  const root = stampHydratePrograms(withDelegates, planCtx);
  let schedule: StitchPlanSchedule | undefined;
  let program: StitchPlan['program'];
  let hops: StitchPlan['hops'];
  if (!planHasCondition(root)) {
    const collected: NonNullable<StitchPlan['hops']> = [];
    collectExecutableHops(root, collected, {});
    if (collected.length) {
      hops = collected;
      schedule = buildPlanSchedule(collected);
      program = compileStitchPlanProgram(root, schedule);
    }
  }
  return {
    operation: planCtx.operation,
    fragments: planCtx.fragments,
    root,
    schedule,
    hops,
    entityReusePlanIndex: buildEntityReusePlanIndex(root),
    allowsInPlaceWireProjection: planAllowsInPlaceWireProjection(root),
    publishRootFields: stampPublishRootFields(planCtx),
    finalizeRootFields: stampFinalizeRootFields(planCtx),
    program,
    variableDefaults: collectVariableDefaults(planCtx.operation, planCtx.schema),
    incomplete: planCtx.incompleteReasons.size > 0,
    incompleteReasons: planCtx.incompleteReasons,
  };
}
