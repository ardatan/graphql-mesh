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
import { planNarrowTapeMode } from './eligibility.js';
import { executeEntityBatchTape, executeEntityFetchTape } from './entityBatch.js';
import { ENTITY_TAPE_ENABLED, NARROW_TAPE_ENABLED } from './flags.js';
import { EMPTY_OBJECT, quotedKey, type ResponseTape } from './responseTape.js';
import { acquireTape, releaseTape, writeResponseFromTape } from './write.js';

export {
  ENTITY_TAPE_ENABLED,
  NARROW_TAPE_ENABLED,
  setEntityTapeEnabled,
  setNarrowTapeDisabled,
  setNarrowTapeEnabled,
} from './flags.js';

/**
 * Try the narrow tape path.
 * - Synchronous `undefined`: plan ineligible / flags off (use object path).
 * - Async/sync `null`: started then failed (caller re-runs object path).
 * - Otherwise a written execution result (bytes; lazy data).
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
    return executeRootTape(plan, ctx);
  }
  return executeFederationTape(plan, ctx);
}

function executeRootTape(
  plan: StitchPlan,
  ctx: BackboneExecutionContext,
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
    return handleMaybePromise(
      () => executeRootFetch(hops[index]!, ctx, tape, tapeRoot, errors),
      ok => (ok ? runHop(index + 1) : false),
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

function executeFederationTape(
  plan: StitchPlan,
  ctx: BackboneExecutionContext,
): MaybePromise<ExecutionResult | null> | undefined {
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

  const runIndex = (index: number): MaybePromise<boolean> => {
    if (index >= hops.length) {
      return true;
    }
    const hop = hops[index]!;
    let settled: MaybePromise<boolean>;
    if (hop.kind === 'Fetch' && hop.rootField != null && hop.entityTypeName == null) {
      settled = executeRootFetch(hop, ctx, tape, tapeRoot, errors);
    } else if (hop.kind === 'BatchFetch') {
      settled = executeEntityBatchTape(hop, ctx, tape, tapeRoot, errors);
    } else if (
      hop.kind === 'Fetch' &&
      hop.entityTypeName != null &&
      (hop.flattenPaths?.length ?? 0) > 0
    ) {
      settled = executeEntityFetchTape(hop, ctx, tape, tapeRoot, errors);
    } else {
      settled = false;
    }
    return handleMaybePromise(
      () => settled,
      ok => (ok ? runIndex(index + 1) : false),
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
      if (tape.member(data, quotedKey(responseKey)) !== -1) {
        tape.link(tapeRoot, data);
      }
      return true;
    },
    () => false,
  );
}
