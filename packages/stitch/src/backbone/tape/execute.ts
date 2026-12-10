import { OperationTypeNode } from 'graphql';
import type { GraphQLError } from 'graphql';
import { requestRawResponse } from '@graphql-tools/executor-common';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import { getSubschemaExecutor } from '../execute/executors.js';
import { hopVariableValue } from '../execute/hopVariableValue.js';
import { shouldForwardRawHopVariable } from '../execute/variables.js';
import { ensureVariableValue } from '../runIf.js';
import type { BackboneExecutionContext, StitchPlan, StitchPlanNode } from '../types.js';
import { addSubgraphResult } from './addSubgraph.js';
import { planNarrowTapeMode, type NarrowTapeMode } from './eligibility.js';
import { EMPTY_OBJECT, quotedKey, type ResponseTape } from './responseTape.js';
import { acquireTape, releaseTape, writeResponseFromTape } from './write.js';

/**
 * Set true only after the root-single-hop microbench shows a win. Until then
 * federation-entity-merge plans fall back to the object path.
 */
export let ENTITY_TAPE_ENABLED = false;

/**
 * Opt-in kill switch. Default off so the draft experiment does not change
 * production execute. Set `MESH_NARROW_TAPE=1` or call {@link setNarrowTapeEnabled}.
 */
export let NARROW_TAPE_ENABLED = process.env.MESH_NARROW_TAPE === '1';

/** Test / experiment hook. */
export function setEntityTapeEnabled(enabled: boolean) {
  ENTITY_TAPE_ENABLED = enabled;
}

/** Test / experiment hook. */
export function setNarrowTapeEnabled(enabled: boolean) {
  NARROW_TAPE_ENABLED = enabled;
}

/** @deprecated use setNarrowTapeEnabled(false) */
export function setNarrowTapeDisabled(disabled: boolean) {
  NARROW_TAPE_ENABLED = !disabled;
}

/**
 * Try the narrow tape path.
 * - Synchronous `undefined`: plan ineligible / entity mode off (use object path).
 * - Async/sync `null`: started then failed (caller re-runs object path).
 * - Otherwise a written execution result.
 */
export function tryExecuteNarrowTape(
  plan: StitchPlan,
  ctx: BackboneExecutionContext,
): MaybePromise<ExecutionResult | null> | undefined {
  if (!NARROW_TAPE_ENABLED) {
    return undefined;
  }
  const mode = planNarrowTapeMode(plan);
  if (!mode) {
    return undefined;
  }
  if (mode === 'federation-entity-merge' && !ENTITY_TAPE_ENABLED) {
    return undefined;
  }
  if (mode === 'root-single-hop') {
    return executeRootTape(plan, ctx, mode);
  }
  return executeFederationTape(plan, ctx, mode);
}

function executeRootTape(
  plan: StitchPlan,
  ctx: BackboneExecutionContext,
  _mode: NarrowTapeMode,
): MaybePromise<ExecutionResult | null> | undefined {
  const hops = rootFetchHops(plan.root);
  if (!hops) {
    return undefined;
  }
  const tape = acquireTape();
  const tapeRoot = tape.add(EMPTY_OBJECT, true);
  const errors: GraphQLError[] = [];

  const runHop = (index: number): MaybePromise<boolean> => {
    if (index >= hops.length) {
      return true;
    }
    const hop = hops[index]!;
    const settled = executeRootFetch(hop, ctx, tape, tapeRoot, errors);
    return handleMaybePromise(
      () => settled,
      ok => {
        if (!ok) {
          return false;
        }
        return runHop(index + 1);
      },
    );
  };

  return handleMaybePromise(
    () => runHop(0),
    ok => {
      if (!ok) {
        releaseTape(tape);
        return null;
      }
      return writeResponseFromTape(
        tape,
        tapeRoot,
        plan.projection!,
        ctx.variableValues,
        ctx.variableDefaults,
        errors,
      );
    },
  );
}

/**
 * Entity link-merge path for the federation bench cell. Enabled only when
 * {@link ENTITY_TAPE_ENABLED} is true (after a root-single-hop win).
 */
function executeFederationTape(
  plan: StitchPlan,
  ctx: BackboneExecutionContext,
  _mode: NarrowTapeMode,
): MaybePromise<ExecutionResult | null> | undefined {
  // Prefer the compiled program hop order when present (sync topo).
  const hops = plan.program?.hops;
  if (!hops?.length) {
    return undefined;
  }
  for (const hop of hops) {
    if (hop.kind === 'Island') {
      return undefined;
    }
  }

  const tape = acquireTape();
  const tapeRoot = tape.add(EMPTY_OBJECT, true);
  const errors: GraphQLError[] = [];

  // Parallel object bag used only to build entity representations via existing
  // merge-entry key functions. Link-merge still happens on the tape.
  const objectRoot: Record<string, any> = ctx.data;

  const runIndex = (index: number): MaybePromise<boolean> => {
    if (index >= hops.length) {
      return true;
    }
    const hop = hops[index]!;
    let settled: MaybePromise<boolean>;
    if (hop.kind === 'Fetch' && hop.rootField != null && hop.entityTypeName == null) {
      settled = executeRootFetch(hop, ctx, tape, tapeRoot, errors, objectRoot);
    } else if (hop.kind === 'BatchFetch') {
      settled = executeEntityBatchTape(hop, ctx, tape, tapeRoot, objectRoot, errors);
    } else if (
      hop.kind === 'Fetch' &&
      hop.entityTypeName != null &&
      (hop.flattenPaths?.length ?? 0) > 0
    ) {
      settled = executeEntityFetchTape(hop, ctx, tape, tapeRoot, objectRoot, errors);
    } else {
      settled = false;
    }
    return handleMaybePromise(
      () => settled,
      ok => {
        if (!ok) {
          return false;
        }
        return runIndex(index + 1);
      },
    );
  };

  return handleMaybePromise(
    () => runIndex(0),
    ok => {
      if (!ok) {
        releaseTape(tape);
        return null;
      }
      return writeResponseFromTape(
        tape,
        tapeRoot,
        plan.projection!,
        ctx.variableValues,
        ctx.variableDefaults,
        errors,
      );
    },
  );
}

function rootFetchHops(
  root: StitchPlanNode,
): Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> | undefined {
  const hops: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>> = [];
  const walk = (node: StitchPlanNode): boolean => {
    if (node.kind === 'Parallel' || node.kind === 'Sequence') {
      return node.nodes.every(walk);
    }
    if (node.kind === 'Fetch' && node.rootField != null && node.entityTypeName == null) {
      hops.push(node);
      return node.continue == null;
    }
    return false;
  };
  return walk(root) && hops.length > 0 ? hops : undefined;
}

function executeRootFetch(
  hop: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  ctx: BackboneExecutionContext,
  tape: ResponseTape,
  tapeRoot: number,
  errors: GraphQLError[],
  objectRoot?: Record<string, any>,
): MaybePromise<boolean> {
  const document = hop.document;
  const rootField = hop.rootField;
  if (!document || !rootField) {
    return false;
  }
  const responseKey = rootField.alias?.value ?? rootField.name.value;
  let variables: Record<string, any> | undefined;
  if (hop.variableNames?.length) {
    variables = Object.create(null);
    for (const name of hop.variableNames) {
      ensureVariableValue(ctx.variableValues, name, ctx.variableDefaults);
      if (!shouldForwardRawHopVariable(ctx, name)) {
        continue;
      }
      if (
        Object.prototype.hasOwnProperty.call(ctx.variableValues, name) &&
        ctx.variableValues[name] !== undefined
      ) {
        const wire = ctx.wireVariableValues;
        variables[name] = hopVariableValue(
          wire != null && Object.prototype.hasOwnProperty.call(wire, name) ? wire[name] : undefined,
          ctx.variableValues[name],
        );
      }
    }
  }
  const executor = getSubschemaExecutor(hop.subschema, ctx.contextValue);
  const request: ExecutionRequest = requestRawResponse({
    document,
    variables,
    context: ctx.contextValue,
    rootValue: hop.subschema.rootValue ?? ctx.rootValue,
    operationType: OperationTypeNode.QUERY,
    operationName: ctx.operation.name?.value,
    signal: ctx.signal,
    subgraphName: hop.subschema.name,
  });

  return handleMaybePromise(
    () => executor(request) as MaybePromise<ExecutionResult>,
    (result: ExecutionResult) => {
      if (result.errors?.length) {
        for (const err of result.errors) {
          errors.push(err as GraphQLError);
        }
      }
      const { data } = addSubgraphResult(tape, result);
      if (data === -1) {
        return true;
      }
      const field = tape.member(data, quotedKey(responseKey));
      if (field !== -1) {
        // Link the field value into an object `{ responseKey: value }` then into root.
        // Simpler: if data only has this key, link data into tapeRoot; else copy member.
        tape.link(tapeRoot, data);
      }
      if (objectRoot && result.data && typeof result.data === 'object') {
        Object.assign(objectRoot, result.data);
      }
      return true;
    },
    () => false,
  );
}

function executeEntityBatchTape(
  _hop: Extract<StitchPlanNode, { kind: 'BatchFetch' }>,
  _ctx: BackboneExecutionContext,
  _tape: ResponseTape,
  _tapeRoot: number,
  _objectRoot: Record<string, any>,
  _errors: GraphQLError[],
): MaybePromise<boolean> {
  // Implemented only when ENTITY_TAPE_ENABLED flips on after a root win.
  return false;
}

function executeEntityFetchTape(
  _hop: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  _ctx: BackboneExecutionContext,
  _tape: ResponseTape,
  _tapeRoot: number,
  _objectRoot: Record<string, any>,
  _errors: GraphQLError[],
): MaybePromise<boolean> {
  return false;
}
