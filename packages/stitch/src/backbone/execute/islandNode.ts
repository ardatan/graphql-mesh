import {
  getArgumentValues,
  isInterfaceType,
  isObjectType,
  isTypeSubTypeOf,
  Kind,
  OperationTypeNode,
  visit,
} from 'graphql';
import type { DocumentNode, GraphQLInterfaceType, GraphQLObjectType, GraphQLSchema } from 'graphql';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { asGetArgumentValuesVariables, getDefinedRootType } from '@graphql-tools/utils';
import type { ExecutionResult } from '@graphql-tools/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import type { MaybePromise } from '@whatwg-node/promise-helpers';
import { isPlanResolvedField, markPlanResolvedField } from '../planResolvedFields.js';
import { getOriginalRootResolve } from '../rootProxyingResolvers.js';
import type { BackboneExecutionContext, StitchPlanNode } from '../types.js';
import { collectEntitiesWithAncestorsAtPath } from './entitiesAtPath.js';
import {
  errorFromIslandThrow,
  harvestEmbeddedErrors,
  maybeAbortMutationAfterNullifiedRoot,
  responsePathFromSegments,
} from './errors.js';
import { awaitMaybePromises } from './executors.js';
import { defineDataProperty } from './hydrateEventPayload.js';
import { mergeRootValues } from './mergeResults.js';
import { parentAndAncestorsMatchTypeGuards } from './typeGuards.js';
import {
  collectUsedVariableNames,
  ensureUsedVariableValues,
  isLeafOutputType,
  markLocalRootLeafKey,
} from './variables.js';

export function executeIslandNode(
  node: Extract<StitchPlanNode, { kind: 'Island' }>,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  const parentType = ctx.schema.getType(node.parentTypeName);
  if (!isObjectType(parentType) && !isInterfaceType(parentType)) {
    return;
  }
  const fieldName = node.fieldNode.name.value;
  const responseKey = node.fieldNode.alias?.value ?? fieldName;

  // Meta-field: no GraphQLField.resolve on the type.
  if (fieldName === '__typename') {
    ctx.data[responseKey] = node.parentTypeName;
    return;
  }

  // Encapsulate `@resolveTo(sourceFieldName: "__typename")`: write the source
  // type name string without a generated additionalResolvers bridge.
  if (node.resolveToTypename != null) {
    const typename = node.resolveToTypename;
    const flattenPaths = node.flattenPaths;
    if (flattenPaths?.length) {
      const seen = new Set<Record<string, any>>();
      for (const path of flattenPaths) {
        for (const { entity: p, ancestors } of collectEntitiesWithAncestorsAtPath(ctx.data, path)) {
          if (
            p != null &&
            typeof p === 'object' &&
            !seen.has(p) &&
            parentMatchesIslandType(p, parentType, ctx.schema) &&
            parentAndAncestorsMatchTypeGuards(
              p,
              ancestors,
              node.parentTypeGuard,
              node.ancestorTypeGuards,
              ctx.schema,
            )
          ) {
            seen.add(p);
            defineDataProperty(p, responseKey, typename);
            markPlanResolvedField(p, responseKey);
          }
        }
      }
      return;
    }
    ctx.data[responseKey] = typename;
    markPlanResolvedField(ctx.data, responseKey);
    return;
  }

  // `__schema` / `__type` are not on `getFields()` — resolve via stock
  // introspection (createDefaultExecutor) so mixed ops keep these roots.
  // Safe: meta-fields are never root-proxied, so this cannot re-enter the plan.
  // (#9922 tip later stamps Island.document and drops this rebuild.)
  if (fieldName === '__schema' || fieldName === '__type') {
    const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
    if (parentType !== rootType || ctx.operation.operation !== 'query') {
      return;
    }
    const usedVars = collectUsedVariableNames(node.fieldNode);
    const usedFragments = new Set<string>();
    const visitedFragments = new Set<string>();
    const collectFragmentClosure = (spreadName: string) => {
      if (visitedFragments.has(spreadName)) {
        return;
      }
      visitedFragments.add(spreadName);
      const frag = ctx.fragments[spreadName];
      if (!frag) {
        return;
      }
      usedFragments.add(spreadName);
      visit(frag, {
        Variable(v) {
          usedVars.add(v.name.value);
        },
        FragmentSpread(spread) {
          collectFragmentClosure(spread.name.value);
        },
      });
    };
    visit(node.fieldNode, {
      FragmentSpread(spread) {
        collectFragmentClosure(spread.name.value);
      },
    });
    const variableDefinitions = (ctx.operation.variableDefinitions ?? []).filter(def =>
      usedVars.has(def.variable.name.value),
    );
    const fragmentDefs = [...usedFragments]
      .map(name => ctx.fragments[name])
      .filter((f): f is NonNullable<typeof f> => f != null);
    const miniDoc: DocumentNode = {
      kind: Kind.DOCUMENT,
      definitions: [
        {
          kind: Kind.OPERATION_DEFINITION,
          operation: OperationTypeNode.QUERY,
          ...(variableDefinitions.length ? { variableDefinitions } : {}),
          selectionSet: {
            kind: Kind.SELECTION_SET,
            selections: [node.fieldNode],
          },
        },
        ...fragmentDefs,
      ],
    };
    return handleMaybePromise(
      () =>
        createDefaultExecutor(ctx.schema)({
          document: miniDoc,
          variables: ctx.variableValues,
          context: ctx.contextValue,
          rootValue: ctx.rootValue,
        }) as MaybePromise<ExecutionResult>,
      (result: ExecutionResult) => {
        if (result.errors?.length) {
          ctx.errors.push(...result.errors);
        }
        if (result.data != null && responseKey in result.data) {
          ctx.data[responseKey] = result.data[responseKey];
        }
      },
    );
  }

  const field = parentType.getFields()[fieldName];
  if (!field?.resolve) {
    return;
  }
  // Root Islands must bypass backboneRootProxyingResolver (would join the
  // in-flight plan and deadlock). Nested Islands keep field.resolve (wraps).
  const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
  const isRootIsland = parentType === rootType;
  const resolve = (isRootIsland ? getOriginalRootResolve(field) : undefined) ?? field.resolve;
  ensureUsedVariableValues(
    collectUsedVariableNames(node.fieldNode),
    ctx.variableValues,
    ctx.variableDefaults,
  );
  const args = getArgumentValues(
    field,
    node.fieldNode,
    asGetArgumentValuesVariables(ctx.variableValues),
  );

  const flattenPaths = node.flattenPaths;

  // Nested Island: resolve on every parent object at the flatten path(s).
  if (flattenPaths?.length) {
    const parentsWithPaths: Array<{
      parent: Record<string, any>;
      gatewayPaths: Array<Array<string | number>>;
    }> = [];
    const byParent = new Map<Record<string, any>, number>();
    for (const path of flattenPaths) {
      for (const { entity: p, ancestors, gatewayPath } of collectEntitiesWithAncestorsAtPath(
        ctx.data,
        path,
      )) {
        if (
          p == null ||
          typeof p !== 'object' ||
          !parentMatchesIslandType(p, parentType, ctx.schema) ||
          !parentAndAncestorsMatchTypeGuards(
            p,
            ancestors,
            node.parentTypeGuard,
            node.ancestorTypeGuards,
            ctx.schema,
          )
        ) {
          continue;
        }
        const existingIdx = byParent.get(p);
        if (existingIdx != null) {
          parentsWithPaths[existingIdx]!.gatewayPaths.push(gatewayPath);
          continue;
        }
        byParent.set(p, parentsWithPaths.length);
        parentsWithPaths.push({ parent: p, gatewayPaths: [gatewayPath] });
      }
    }
    if (!parentsWithPaths.length) {
      return;
    }
    const jobs = parentsWithPaths.map(({ parent, gatewayPaths }) => {
      const pathSegments: Array<string | number> = [...(gatewayPaths[0] ?? []), responseKey];
      const info = {
        schema: ctx.schema,
        parentType,
        returnType: field.type,
        fieldName,
        fieldNodes: [node.fieldNode],
        fragments: ctx.fragments,
        operation: ctx.operation,
        variableValues: ctx.variableValues,
        path: responsePathFromSegments(pathSegments, node.parentTypeName),
      } as any;
      // Call via `{ [fieldName]: resolve }[fieldName](...)` so V8 stacks keep
      // `at Object.throwMe` (classic graphql-js / getMesh stack-trace parity).
      const callResolve = { [fieldName]: resolve! }[fieldName]!;
      return handleMaybePromise(
        () => callResolve(parent, args, ctx.contextValue, info),
        result => {
          const harvested = harvestEmbeddedErrors(result, pathSegments, ctx.errors);
          // Same Shared-parent dual-write merge as resolveToWrite: keep both
          // composite selections when overlapping interface Islands match.
          // Seeded parent properties are not prior plan writes - replace those.
          if (
            harvested != null &&
            isPlanResolvedField(parent, responseKey) &&
            Object.prototype.hasOwnProperty.call(parent, responseKey) &&
            parent[responseKey] != null
          ) {
            defineDataProperty(
              parent,
              responseKey,
              mergeRootValues(parent[responseKey], harvested),
            );
          } else {
            defineDataProperty(parent, responseKey, harvested === undefined ? null : harvested);
          }
          markPlanResolvedField(parent, responseKey);
        },
        err => {
          for (const gatewayPath of gatewayPaths) {
            ctx.errors.push(
              errorFromIslandThrow(err, [...gatewayPath, responseKey], node.fieldNode),
            );
          }
          defineDataProperty(parent, responseKey, null);
          markPlanResolvedField(parent, responseKey);
        },
      );
    });
    // `continue` is a separate dataflow hop gated on this Island's id -
    // do not tree-walk it here (would double-execute).
    return awaitMaybePromises(jobs);
  }

  // Root Island: write into ctx.data[responseKey].
  const rootPathSegments: Array<string | number> = [responseKey];
  const info = {
    schema: ctx.schema,
    parentType: rootType,
    returnType: field.type,
    fieldName,
    fieldNodes: [node.fieldNode],
    fragments: ctx.fragments,
    operation: ctx.operation,
    variableValues: ctx.variableValues,
    path: responsePathFromSegments(rootPathSegments, rootType.name),
  } as any;

  const callRootResolve = { [fieldName]: resolve! }[fieldName]!;
  return handleMaybePromise(
    () => callRootResolve(ctx.rootValue, args, ctx.contextValue, info),
    result => {
      const harvested = harvestEmbeddedErrors(result, rootPathSegments, ctx.errors);
      // Keep gateway-internal leaf values for schema completion (root proxies
      // skip parseValue via LOCAL_ROOT_LEAF_KEYS). Direct executor projection
      // serializes once for the client wire form.
      ctx.data[responseKey] = harvested;
      if (isLeafOutputType(field.type)) {
        markLocalRootLeafKey(ctx.data, responseKey);
      }
      // Resolver returned null for a NonNull mutation root (no throw): same
      // abort as Fetch writeRootResult / Island rejection path.
      maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, fieldName);
      // continue: dataflow hop, not tree execute
    },
    err => {
      // Local/gateway Island throws must become GraphQL errors (classic parity),
      // not reject the whole plan - otherwise result.errors is empty.
      ctx.errors.push(errorFromIslandThrow(err, responseKey, node.fieldNode));
      ctx.data[responseKey] = null;
      maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, fieldName);
    },
  );
}

/**
 * Nested Island parents at a shared list path may be mixed concretes
 * (`User` + `Team`). Only invoke the resolver for objects that match the
 * Island's parent type (exact concrete, or interface implementers).
 */
export function parentMatchesIslandType(
  parent: Record<string, any>,
  parentType: GraphQLObjectType | GraphQLInterfaceType,
  schema: GraphQLSchema,
): boolean {
  const tn = parent.__typename;
  if (tn == null) {
    return true;
  }
  if (tn === parentType.name) {
    return true;
  }
  const runtime = schema.getType(tn);
  return isObjectType(runtime) && isTypeSubTypeOf(schema, runtime, parentType);
}
