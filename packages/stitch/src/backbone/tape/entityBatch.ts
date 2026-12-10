import { OperationTypeNode } from 'graphql';
import type { GraphQLError } from 'graphql';
import { requestRawResponse } from '@graphql-tools/executor-common';
import type { ExecutionRequest, ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import {
  bindMergeHopVariables,
  matchEntityParent,
  projectRepresentations,
} from '../execute/batchFetchNode.js';
import { getSubschemaExecutor } from '../execute/executors.js';
import { getBatchedMergeEntry, mergeArgsFromKeys } from '../mergeEntry.js';
import { parentWithStitchKeysAsFields } from '../stitchKeyAlias.js';
import type { BackboneExecutionContext, StitchPlanNode } from '../types.js';
import { addSubgraphResult } from './addSubgraph.js';
import { K_ARR, K_OBJ, K_PRIM, K_STR, quotedKey, type ResponseTape } from './responseTape.js';
import { forEachAtFlattenPaths, tapeMatchesEntityType } from './traverse.js';

const ENTITIES_KEY = quotedKey('_entities');
const TYPENAME_KEY = quotedKey('__typename');

const SLOTS = 6;

/**
 * Cheap stub for merge `key()`: top-level scalars across the merge chain
 * (+ __typename). Skips nested objects/arrays so we do not materialize the
 * whole entity tree just to build representations.
 */
function readKeyStub(tape: ResponseTape, node: number): Record<string, any> {
  const out: Record<string, any> = Object.create(null);
  if (tape.kind(node) !== K_OBJ) {
    return out;
  }
  const t = tape.tape;
  for (let p = node; p !== -1; p = t[p + 5]!) {
    if (t[p] !== K_OBJ) {
      continue;
    }
    const end = t[p + 3]!;
    for (let k = p + SLOTS; k < end; ) {
      const keyName = tape.string(k);
      const value = k + SLOTS;
      if (
        keyName &&
        !(keyName in out) &&
        (t[value] === K_STR || t[value] === K_PRIM) &&
        !tape.isNull(value)
      ) {
        out[keyName] = tape.read(value);
      }
      k = t[value + 3]!;
    }
  }
  const tn = tape.get(node, TYPENAME_KEY);
  if (tn !== -1 && !tape.isNull(tn)) {
    out.__typename = tape.typename(tn);
  }
  return out;
}

/**
 * Plain federation BatchFetch on the tape: collect parents by flattenPaths,
 * build representations from a cheap tape.read of each parent stub, request
 * raw `_entities` bytes, then link each returned entity into its parent node.
 */
export function executeEntityBatchTape(
  hop: Extract<StitchPlanNode, { kind: 'BatchFetch' }>,
  ctx: BackboneExecutionContext,
  tape: ResponseTape,
  tapeRoot: number,
  errors: GraphQLError[],
): MaybePromise<boolean> {
  if (hop.document == null || !hop.aliases.length) {
    return false;
  }
  const entries = [];
  for (const alias of hop.aliases) {
    if ((alias.contextArguments?.length ?? 0) > 0) {
      return false;
    }
    const entry = getBatchedMergeEntry(hop.subschema, alias.entityTypeName);
    if (entry == null) {
      return false;
    }
    entries.push(entry);
  }

  type Prep = {
    aliasIndex: number;
    entityTypeName: string;
    parentNodes: number[];
    parentKeyIndex: number[];
    keyOffset: number;
    keyCount: number;
  };
  const prepared: Prep[] = [];
  const allKeys: any[] = [];

  for (let i = 0; i < hop.aliases.length; i++) {
    const alias = hop.aliases[i]!;
    const entry = entries[i]!;
    const parentNodes: number[] = [];
    const seen = new Set<number>();
    forEachAtFlattenPaths(tape, tapeRoot, alias.flattenPaths, node => {
      if (seen.has(node)) {
        return;
      }
      if (!tapeMatchesEntityType(tape, node, alias.entityTypeName)) {
        const stub = readKeyStub(tape, node);
        if (!matchEntityParent(stub, alias.entityTypeName, ctx.schema)) {
          return;
        }
      }
      seen.add(node);
      parentNodes.push(node);
    });

    if (!parentNodes.length) {
      prepared.push({
        aliasIndex: i,
        entityTypeName: alias.entityTypeName,
        parentNodes: [],
        parentKeyIndex: [],
        keyOffset: allKeys.length,
        keyCount: 0,
      });
      continue;
    }

    const parents = parentNodes.map(n =>
      parentWithStitchKeysAsFields(readKeyStub(tape, n) as any),
    );
    const projected = projectRepresentations(parents, hop.subschema, alias.entityTypeName, entry);
    if (!projected) {
      return false;
    }
    const keyOffset = allKeys.length;
    for (const key of projected.keys) {
      allKeys.push(key);
    }
    prepared.push({
      aliasIndex: i,
      entityTypeName: alias.entityTypeName,
      parentNodes,
      parentKeyIndex: projected.parentKeyIndex,
      keyOffset,
      keyCount: projected.keys.length,
    });
  }

  if (!allKeys.length) {
    return true;
  }

  let mergeEntry = entries[0]!;
  for (let i = prepared.length - 1; i >= 0; i--) {
    if (prepared[i]!.keyCount > 0) {
      mergeEntry = entries[prepared[i]!.aliasIndex]!;
      break;
    }
  }
  const fieldName = mergeEntry.fieldName;
  const variables = bindMergeHopVariables(
    mergeArgsFromKeys(mergeEntry, allKeys, hop.subschema.schema),
    hop.variableNames,
    ctx,
    hop.mergeVariableName,
  );

  const executor = getSubschemaExecutor(hop.subschema, ctx.contextValue);
  const request: ExecutionRequest = requestRawResponse({
    document: hop.document,
    variables,
    context: ctx.contextValue,
    rootValue: hop.subschema.rootValue ?? ctx.rootValue,
    operationType: OperationTypeNode.QUERY,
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
      const returned = tape.member(data, quotedKey(fieldName));
      if (returned === -1 || tape.kind(returned) !== K_ARR) {
        // Fallback: fieldName may be `_entities`.
        const entities = tape.member(data, ENTITIES_KEY);
        if (entities === -1 || tape.kind(entities) !== K_ARR) {
          return false;
        }
        return linkEntities(tape, entities, prepared);
      }
      return linkEntities(tape, returned, prepared);
    },
    () => false,
  );
}

function linkEntities(
  tape: ResponseTape,
  returned: number,
  prepared: Array<{
    parentNodes: number[];
    parentKeyIndex: number[];
    keyOffset: number;
    keyCount: number;
  }>,
): boolean {
  const items: number[] = [];
  tape.forEachItem(returned, item => items.push(item));
  const linked = new Set<number>();
  for (const prep of prepared) {
    if (!prep.keyCount) {
      continue;
    }
    for (let i = 0; i < prep.parentNodes.length; i++) {
      const ki = prep.parentKeyIndex[i]!;
      if (ki < 0) {
        continue;
      }
      const entity = items[prep.keyOffset + ki];
      if (entity === undefined || tape.kind(entity) !== K_OBJ) {
        continue;
      }
      const parent = prep.parentNodes[i]!;
      tape.link(parent, linked.has(entity) ? tape.copyValue(entity) : entity);
      linked.add(entity);
    }
  }
  return true;
}

/** Single-type entity Fetch with flattenPaths (non-batched). */
export function executeEntityFetchTape(
  hop: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  ctx: BackboneExecutionContext,
  tape: ResponseTape,
  tapeRoot: number,
  errors: GraphQLError[],
): MaybePromise<boolean> {
  if (!hop.entityTypeName || !hop.flattenPaths?.length || !hop.document) {
    return false;
  }
  // Reuse BatchFetch path shape with a synthetic single alias.
  return executeEntityBatchTape(
    {
      kind: 'BatchFetch',
      id: hop.id,
      dependsOn: hop.dependsOn,
      subschema: hop.subschema,
      document: hop.document,
      variableNames: hop.variableNames,
      mergeVariableName: hop.mergeVariableName,
      aliases: [
        {
          alias: '_e0',
          entityTypeName: hop.entityTypeName,
          selectionSet: hop.selectionSet,
          flattenPaths: hop.flattenPaths,
          runIf: hop.runIf,
          contextArguments: hop.contextArguments,
        },
      ],
    },
    ctx,
    tape,
    tapeRoot,
    errors,
  );
}
