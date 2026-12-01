import {
  getVariableValues as coerceVariableValues,
  getArgumentValues,
  getNamedType,
  getNullableType,
  GraphQLError,
  isInterfaceType,
  isLeafType,
  isListType,
  isNonNullType,
  isNullableType,
  isObjectType,
  isTypeSubTypeOf,
  isUnionType,
  Kind,
  OperationTypeNode,
  parseType,
  visit,
  type ArgumentNode,
  type ASTNode,
  type DocumentNode,
  type FieldNode,
  type FragmentDefinitionNode,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLSchema,
  type SelectionNode,
  type SelectionSetNode,
  type TypeNode,
  type VariableDefinitionNode,
} from 'graphql';
import { getInterpolationKeys, stringInterpolator } from '@graphql-mesh/string-interpolation';
import {
  createDefaultExecutor,
  delegateToSchema,
  FIELD_SUBSCHEMA_MAP_SYMBOL,
  mergeFields,
  OBJECT_SUBSCHEMA_SYMBOL,
  UNPATHED_ERRORS_SYMBOL,
  type StitchingInfo,
  type Subschema,
} from '@graphql-tools/delegate';
// Annotation uses Symbol keys (JSON-invisible) via direct assign - cheaper than
// annotateExternalObject's Object.defineProperties on large entity lists.
import { CRITICAL_ERROR } from '@graphql-tools/executor';
import {
  getDefinedRootType,
  getDirectiveExtensions,
  mergeDeep,
  relocatedError,
  type ExecutionRequest,
  type ExecutionResult,
} from '@graphql-tools/utils';
import { handleMaybePromise, isPromise, type MaybePromise } from '@whatwg-node/promise-helpers';
import { asGetArgumentValuesVariables } from '../variableValues.js';
import { BackboneStatus, setBackboneStatus } from './backboneStatus.js';
import {
  bindContextSelectionPathForFlattenPath,
  contextProviderParentDepth,
  providerOccurrenceAllocKey,
  readContextValue,
  resolveContextAncestor,
  stableStringifyContext,
} from './contextArguments.js';
import {
  buildBatchedMergeDocument,
  getBatchedMergeEntry,
  inferMergeArgName,
} from './mergeEntry.js';
import {
  copyPlanResolvedFields,
  isPlanResolvedField,
  markPlanResolvedField,
} from './planResolvedFields.js';
import {
  buildPlanSchedule,
  collectExecutableHops,
  freshWaits,
  type ScheduledHop,
} from './planSchedule.js';
import { getOriginalRootResolve } from './rootProxyingResolvers.js';
import { ensureVariableValue, evaluateRunIf } from './runIf.js';
import type {
  BackboneExecutionContext,
  PathSegment,
  StitchContextArgument,
  StitchPlan,
  StitchPlanNode,
  StitchPlanSchedule,
} from './types.js';

/** Explicit wire/input values for raw subgraph hops (GQL17 sources[].value). */
export const WIRE_VARIABLE_VALUES = Symbol.for('graphql-tools.stitch.wireVariableValues');

/**
 * Coerced variable bag built once in {@link executeStitchPlan}, handed to the
 * executor for projection so `parseValue` is not run a second time.
 * Non-enumerable on the result; cleared after projection reads it.
 */
export const COERCED_VARIABLE_VALUES = Symbol.for('graphql-tools.stitch.coercedVariableValues');

const EMPTY_SUPPLIED_VARIABLE_NAMES: ReadonlySet<string> = new Set();

/**
 * Whether a hop variable should be forwarded on a raw subgraph request.
 * Typed plan defaults stay in `variableValues` for local evaluation; omit
 * originally absent names when the prepared document carries the default so
 * the subgraph sees the AST default (e.g. enum name) rather than a coerced
 * internal value.
 */
function shouldForwardRawHopVariable(ctx: BackboneExecutionContext, name: string): boolean {
  if ((ctx.suppliedVariableNames ?? EMPTY_SUPPLIED_VARIABLE_NAMES).has(name)) {
    return true;
  }
  return !(
    ctx.variableDefaults != null && Object.prototype.hasOwnProperty.call(ctx.variableDefaults, name)
  );
}

/**
 * Root response keys written by local Island leaf resolvers. Schema completion
 * keeps their gateway-internal values (skip parseValue); direct executor
 * projection serializes once for the client.
 */
export const LOCAL_ROOT_LEAF_KEYS = Symbol.for('graphql-tools.stitch.localRootLeafKeys');

/** True when the named type (after non-null / list wrappers) is a leaf. */
function isLeafOutputType(returnType: GraphQLOutputType): boolean {
  return isLeafType(getNamedType(returnType));
}

function markLocalRootLeafKey(data: Record<string, any>, responseKey: string): void {
  let keys = data[LOCAL_ROOT_LEAF_KEYS as any] as Set<string> | undefined;
  if (!keys) {
    keys = new Set();
    Object.defineProperty(data, LOCAL_ROOT_LEAF_KEYS, {
      value: keys,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  keys.add(responseKey);
}

/**
 * Cached shape of an entity selection for reuse checks. Leaf-only hops use the
 * cheap key loop (pre-1d597494); nested/fragment selections pay the deep walk
 * only after a top-level key precheck passes.
 */
type ReuseSelectionInfo = {
  leafOnly: boolean;
  /** Top-level response keys (excl. __typename); deep nests still listed. */
  topKeys: string[];
  /** True when any selectable field carries arguments (not reuse-safe). */
  hasArguments: boolean;
};

const reuseSelectionInfoCache = new WeakMap<SelectionSetNode, ReuseSelectionInfo>();

function selectionHasArguments(selectionSet: SelectionSetNode): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.arguments?.length) {
        return true;
      }
      if (sel.selectionSet && selectionHasArguments(sel.selectionSet)) {
        return true;
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (selectionHasArguments(sel.selectionSet)) {
        return true;
      }
    }
  }
  return false;
}

function getReuseSelectionInfo(selectionSet: SelectionSetNode): ReuseSelectionInfo {
  const cached = reuseSelectionInfoCache.get(selectionSet);
  if (cached) {
    return cached;
  }
  let leafOnly = true;
  const topKeys: string[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      topKeys.push(sel.alias?.value ?? sel.name.value);
      if (sel.selectionSet) {
        leafOnly = false;
      }
    } else {
      // Inline fragments / spreads: not a pure leaf key list.
      leafOnly = false;
    }
  }
  const info: ReuseSelectionInfo = {
    leafOnly,
    topKeys,
    hasArguments: selectionHasArguments(selectionSet),
  };
  reuseSelectionInfoCache.set(selectionSet, info);
  return info;
}

function leafKeysSatisfied(value: Record<string, any>, keys: readonly string[]): boolean {
  if (!keys.length) {
    return false;
  }
  for (const k of keys) {
    if (value[k] === undefined) {
      return false;
    }
  }
  return true;
}

/**
 * Deep walk: nested trees + matching inline fragments. Fragment spreads → false.
 * Callers should prefer {@link selectionSatisfiedBy} which fast-paths leaves.
 */
function selectionSatisfiedByDeep(
  value: Record<string, any>,
  selectionSet: SelectionSetNode,
  schema?: GraphQLSchema,
): boolean {
  let sawApplicableSelection = false;
  let sawTypeConditionedFragment = false;
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        continue;
      }
      // Argument-bearing fields are invocation-specific — never treat as reused.
      if (sel.arguments?.length) {
        return false;
      }
      sawApplicableSelection = true;
      const key = sel.alias?.value ?? sel.name.value;
      if (value[key] === undefined) {
        return false;
      }
      if (!sel.selectionSet) {
        continue;
      }
      const child = value[key];
      if (child == null) {
        continue; // null is a complete answer for the nested selection
      }
      if (Array.isArray(child)) {
        for (const item of child) {
          if (
            item != null &&
            typeof item === 'object' &&
            !selectionSatisfiedBy(item, sel.selectionSet, schema)
          ) {
            return false;
          }
        }
      } else if (typeof child === 'object') {
        if (!selectionSatisfiedBy(child, sel.selectionSet, schema)) {
          return false;
        }
      } else {
        return false;
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (sel.typeCondition) {
        sawTypeConditionedFragment = true;
        const tn = value.__typename;
        if (tn != null && tn !== sel.typeCondition.name.value) {
          // Concrete runtime that implements an abstract condition still applies
          // (e.g. Book under ... on Node). Unrelated concretes skip; interface
          // __typename (@interfaceObject) is not yet a concrete match.
          const runtime = schema?.getType(tn);
          const condition = schema?.getType(sel.typeCondition.name.value);
          if (
            schema != null &&
            runtime != null &&
            condition != null &&
            isObjectType(runtime) &&
            isTypeSubTypeOf(schema, runtime, condition)
          ) {
            // apply fragment below
          } else if (runtime != null && (isInterfaceType(runtime) || !isObjectType(runtime))) {
            return false;
          } else {
            continue;
          }
        }
      }
      sawApplicableSelection = true;
      if (!selectionSatisfiedBy(value, sel.selectionSet, schema)) {
        return false;
      }
    } else {
      return false;
    }
  }
  // Stub concretes (StubMajor) under a union selection of only
  // `... on MajorSuccess` / `... on MajorError` match no fragment — not
  // satisfied; the merge hop must still run.
  if (sawTypeConditionedFragment && !sawApplicableSelection) {
    return false;
  }
  return true;
}

/**
 * True when `value` already holds every field in `selectionSet`.
 * Leaf-only: O(keys) like pre-nested-reuse. Nested: top-level miss rejects
 * before any deep/list walk (federation TestQuery hot path).
 */
function selectionSatisfiedBy(
  value: Record<string, any> | null | undefined,
  selectionSet: SelectionSetNode,
  schema?: GraphQLSchema,
): boolean {
  if (value == null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const info = getReuseSelectionInfo(selectionSet);
  // Arg-bearing selections are invocation-specific — never reuse from cache.
  if (info.hasArguments) {
    return false;
  }
  if (info.leafOnly) {
    return leafKeysSatisfied(value, info.topKeys);
  }
  // Nested / fragments: cheap reject when any top-level field is missing.
  if (info.topKeys.length && !leafKeysSatisfied(value, info.topKeys)) {
    return false;
  }
  return selectionSatisfiedByDeep(value, selectionSet, schema);
}

/** Copy missing selection fields (incl. nested) from cached entity onto parent. */
function copySelectionFromCached(
  parent: Record<string, any>,
  cached: Record<string, any>,
  selectionSet: SelectionSetNode,
  schema?: GraphQLSchema,
): void {
  const info = getReuseSelectionInfo(selectionSet);
  if (info.leafOnly) {
    for (const k of info.topKeys) {
      if (parent[k] === undefined && cached[k] !== undefined) {
        parent[k] = cached[k];
      }
    }
    if (cached.__typename != null && parent.__typename == null) {
      parent.__typename = cached.__typename;
    }
    return;
  }
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD) {
      if (sel.name.value === '__typename') {
        if (parent.__typename == null && cached.__typename != null) {
          parent.__typename = cached.__typename;
        }
        continue;
      }
      // Never copy arg-bearing fields from a prior invocation's cache.
      if (sel.arguments?.length) {
        continue;
      }
      const key = sel.alias?.value ?? sel.name.value;
      if (cached[key] === undefined) {
        continue;
      }
      if (sel.selectionSet) {
        if (parent[key] === undefined) {
          parent[key] = cached[key];
          continue;
        }
        const pv = parent[key];
        const cv = cached[key];
        if (
          pv != null &&
          typeof pv === 'object' &&
          !Array.isArray(pv) &&
          cv != null &&
          typeof cv === 'object' &&
          !Array.isArray(cv)
        ) {
          copySelectionFromCached(pv, cv, sel.selectionSet, schema);
        } else if (Array.isArray(pv) && Array.isArray(cv) && pv.length === cv.length) {
          for (let i = 0; i < pv.length; i++) {
            if (
              pv[i] != null &&
              typeof pv[i] === 'object' &&
              cv[i] != null &&
              typeof cv[i] === 'object'
            ) {
              copySelectionFromCached(pv[i], cv[i], sel.selectionSet, schema);
            } else if (pv[i] === undefined && cv[i] !== undefined) {
              pv[i] = cv[i];
            }
          }
        }
      } else if (parent[key] === undefined) {
        parent[key] = cached[key];
      }
    } else if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (sel.typeCondition) {
        const tn = parent.__typename ?? cached.__typename;
        if (tn != null && tn !== sel.typeCondition.name.value) {
          const runtime = schema?.getType(tn);
          const condition = schema?.getType(sel.typeCondition.name.value);
          if (!(
            schema != null &&
            runtime != null &&
            condition != null &&
            isObjectType(runtime) &&
            isTypeSubTypeOf(schema, runtime, condition)
          )) {
            continue;
          }
        }
      }
      copySelectionFromCached(parent, cached, sel.selectionSet, schema);
    }
  }
}

/** Entity reuse is always on for queries; mutations and streams hard-skip. */
function entityReuseAllowed(ctx: BackboneExecutionContext): boolean {
  if (ctx.operation.operation === 'mutation') {
    return false;
  }
  // Never copy once the request already has an error (nulls must not be reused).
  if (ctx.errors.length) {
    return false;
  }
  return true;
}

function representationHash(
  parent: Record<string, any>,
  hopSubschema: Subschema,
  entityTypeName: string,
  /** Context value tuple identity; required for contextual hops. */
  contextIdentity?: string | null,
): string | null {
  const sub = hopSubschema.name ?? `anon:${entityTypeName}`;
  const withContext = (base: string) =>
    contextIdentity != null && contextIdentity !== '' ? `${base}::ctx:${contextIdentity}` : base;
  const entry = getBatchedMergeEntry(hopSubschema, entityTypeName);
  if (entry) {
    const key = entry.key(parent);
    if (key == null) {
      return null;
    }
    const cacheKeyFn = entry.dataLoaderOptions?.cacheKeyFn;
    const identity = cacheKeyFn != null ? String(cacheKeyFn(key)) : JSON.stringify(key);
    // Scope by subgraph + type + key (+ context when contextual).
    return withContext(`${sub}::${entityTypeName}::${identity}`);
  }
  // Classic stitching merge (`args` / selectionSet) — hash key fields from
  // selectionSet so we do not invoke user `args()` (call-count sensitive;
  // also may be expensive). Fall back to args() only when no selectionSet.
  const mergeConfig = hopSubschema.merge?.[entityTypeName];
  if (!mergeConfig) {
    return null;
  }
  if (mergeConfig.selectionSet != null) {
    const keyFields: Record<string, any> = {};
    const ss = typeof mergeConfig.selectionSet === 'string' ? mergeConfig.selectionSet : undefined;
    if (typeof ss === 'string') {
      // Split on whitespace and commas so `{ id,region }` and `{ id region }`
      // both yield distinct key fields (not a single `id,region` property).
      for (const part of ss.replace(/[{}]/g, ' ').split(/[\s,]+/)) {
        if (part && part !== '__typename') {
          keyFields[part] = parent[part];
        }
      }
    }
    return withContext(`${sub}::${entityTypeName}::keys:${JSON.stringify(keyFields)}`);
  }
  if (typeof mergeConfig.args === 'function') {
    try {
      const args = mergeConfig.args(parent);
      if (args == null) {
        return null;
      }
      return withContext(`${sub}::${entityTypeName}::args:${JSON.stringify(args)}`);
    } catch {
      return null;
    }
  }
  if (typeof mergeConfig.key === 'function') {
    const key = mergeConfig.key(parent);
    if (key == null) {
      return null;
    }
    return withContext(`${sub}::${entityTypeName}::key:${JSON.stringify(key)}`);
  }
  return null;
}

/**
 * Merge-key field names for an entity on a hop subschema (selectionSet keys).
 * Always retained in the reuse snapshot even when the field def has args.
 */
function entityMergeKeyFieldNames(hopSubschema: Subschema, entityTypeName: string): Set<string> {
  const names = new Set<string>();
  const mergeConfig = hopSubschema.merge?.[entityTypeName];
  if (mergeConfig?.selectionSet == null) {
    return names;
  }
  const ss = typeof mergeConfig.selectionSet === 'string' ? mergeConfig.selectionSet : undefined;
  if (typeof ss === 'string') {
    for (const part of ss.replace(/[{}]/g, ' ').split(/\s+/)) {
      if (part && part !== '__typename') {
        names.add(part);
      }
    }
  }
  return names;
}

/**
 * Shallow snapshot for entity reuse. Omits fields whose GraphQL field def on
 * the entity type has arguments — those values are invocation-specific
 * (`quote(currency: USD)` must not seed a later `quote` with a different
 * currency). Keeps `__typename` and merge key fields.
 */
function snapshotEntityForReuse(
  parent: Record<string, any>,
  hopSubschema: Subschema,
  entityTypeName: string,
): Record<string, any> {
  const schema = hopSubschema.transformedSchema ?? hopSubschema.schema;
  const type = schema?.getType(entityTypeName);
  const fields =
    type != null && (isObjectType(type) || isInterfaceType(type)) ? type.getFields() : undefined;
  if (fields == null) {
    return { ...parent };
  }
  const keyFields = entityMergeKeyFieldNames(hopSubschema, entityTypeName);
  const snap: Record<string, any> = { ...parent };
  for (const key of Object.keys(snap)) {
    if (key === '__typename' || keyFields.has(key)) {
      continue;
    }
    const fieldDef = fields[key];
    if (fieldDef != null && fieldDef.args.length > 0) {
      delete snap[key];
    }
  }
  return snap;
}

function rememberEntityForReuse(
  ctx: BackboneExecutionContext,
  hopSubschema: Subschema,
  entityTypeName: string,
  parent: Record<string, any>,
  contextIdentity?: string | null,
): void {
  if (!entityReuseAllowed(ctx)) {
    return;
  }
  const hash = representationHash(parent, hopSubschema, entityTypeName, contextIdentity);
  if (!hash) {
    return;
  }
  if (!ctx.entityByRepHash) {
    ctx.entityByRepHash = new Map();
  }
  // Store a shallow snapshot of current parent fields for later copy.
  // Prefer the richer snapshot when the same rep was already seeded (root +
  // later entity hop) so a partial overwrite cannot drop covered leaves.
  // Argument-bearing values are omitted so a later hop with different/default
  // args cannot reuse an invocation-specific leaf.
  const prior = ctx.entityByRepHash.get(hash);
  const merged = prior ? { ...prior, ...parent } : { ...parent };
  ctx.entityByRepHash.set(hash, snapshotEntityForReuse(merged, hopSubschema, entityTypeName));
}

/**
 * Seed entity-reuse cache from root Query/Mutation field results so later
 * `_entities` hops for the same rep (overlapping IDs across roots vs nested
 * paths) can skip HTTP. Only top-level return objects are seeded — nested
 * foreign stubs in the same payload are incomplete keys from other subgraphs.
 */
function seedEntityReuseFromRootValue(
  ctx: BackboneExecutionContext,
  hopSubschema: Subschema,
  value: unknown,
  returnType: GraphQLOutputType | undefined,
): void {
  if (!entityReuseAllowed(ctx) || value == null || returnType == null) {
    return;
  }
  const named = getNamedType(returnType);
  if (!isObjectType(named) && !isInterfaceType(named) && !isUnionType(named)) {
    return;
  }
  const items = Array.isArray(value) ? value : [value];
  for (const item of items) {
    if (item == null || typeof item !== 'object' || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, any>;
    const typeName =
      typeof record.__typename === 'string'
        ? record.__typename
        : isObjectType(named)
          ? named.name
          : undefined;
    if (!typeName) {
      continue;
    }
    // representationHash no-ops when this subschema does not merge `typeName`.
    rememberEntityForReuse(ctx, hopSubschema, typeName, record);
  }
}

/**
 * Copy reused fields onto parent when a prior hop already produced the same
 * representation with the needed leaves. Returns true when parent is complete.
 */
function tryReuseEntityIntoParent(
  ctx: BackboneExecutionContext,
  hopSubschema: Subschema,
  entityTypeName: string,
  parent: Record<string, any>,
  selectionSet: SelectionSetNode,
  contextIdentity?: string | null,
): boolean {
  const hasContextIdentity = contextIdentity != null && contextIdentity !== '';
  if (!entityReuseAllowed(ctx) || !ctx.entityByRepHash?.size) {
    // Fall back: parent already has the needed selection from an earlier merge.
    // Contextual hops must not reuse on presence alone — a prior hop may have
    // written the same leaves under a different context identity.
    if (hasContextIdentity) {
      return false;
    }
    return selectionSatisfiedBy(parent, selectionSet, ctx.schema);
  }
  // Presence shortcut is only safe without a context identity. Contextual
  // reuse must match the stored representation under the same group key.
  if (!hasContextIdentity && selectionSatisfiedBy(parent, selectionSet, ctx.schema)) {
    return true;
  }
  const hash = representationHash(parent, hopSubschema, entityTypeName, contextIdentity);
  if (!hash) {
    return false;
  }
  const cached = ctx.entityByRepHash.get(hash);
  if (!cached || !selectionSatisfiedBy(cached, selectionSet, ctx.schema)) {
    return false;
  }
  // Cached already satisfied the selection — copy is sufficient (no re-walk).
  copySelectionFromCached(parent, cached, selectionSet, ctx.schema);
  return true;
}

/**
 * Subgraph executor as configured on the Subschema. Gateway/fusion already
 * wraps with getBatchingExecutor when `batch` is enabled - do not re-wrap.
 */
function getSubschemaExecutor(subschema: Subschema) {
  return subschema.executor ?? createDefaultExecutor(subschema.schema);
}

/**
 * Return type for `@resolveTo` hops that call `delegateToSchema` with a
 * transformed (public) field name. `getDelegationContext` looks up the field
 * on the raw transport schema unless `returnType` / `info.returnType` is set;
 * rename transforms expose public names (`writers`) that only exist on
 * `transformedSchema`. Prefer that, then fall back to the raw schema
 * (encapsulate/prefix stamps the transport name). Never use the gateway
 * field's type here — that skips remote type validation.
 */
function resolveToHopReturnType(
  subschema: Subschema,
  operation: OperationTypeNode,
  fieldName: string,
): GraphQLOutputType | undefined {
  for (const schema of [subschema.transformedSchema, subschema.schema]) {
    if (schema == null) {
      continue;
    }
    const root = getDefinedRootType(schema, operation);
    const field = root.getFields()[fieldName];
    if (field != null) {
      return field.type;
    }
  }
  return undefined;
}

/**
 * Hive Parallel pattern: only real promises enter `Promise.all`. Sync
 * completions stay sync - never `Promise.resolve` every job (extra microtasks).
 */
function awaitMaybePromises(jobs: ReadonlyArray<MaybePromise<unknown>>): MaybePromise<void> {
  const promises: PromiseLike<unknown>[] = [];
  for (const job of jobs) {
    if (isPromise(job)) {
      promises.push(job);
    }
  }
  if (promises.length === 0) {
    return;
  }
  if (promises.length === 1) {
    return Promise.resolve(promises[0]!).then(() => {
      /* drain */
    });
  }
  return Promise.all(promises).then(() => {
    /* drain */
  });
}

/**
 * Like `awaitMaybePromises` but preserves per-job values. Sync slots are kept
 * as-is; only promise slots are awaited and filled back by index.
 */
function allMaybePromises<T>(jobs: ReadonlyArray<MaybePromise<T>>): MaybePromise<T[]> {
  const results: T[] = new Array(jobs.length);
  const promises: PromiseLike<T>[] = [];
  const indices: number[] = [];
  for (let i = 0; i < jobs.length; i++) {
    const job = jobs[i]!;
    if (isPromise(job)) {
      promises.push(job);
      indices.push(i);
    } else {
      results[i] = job as T;
    }
  }
  if (promises.length === 0) {
    return results;
  }
  return Promise.all(promises).then(resolved => {
    for (let k = 0; k < resolved.length; k++) {
      results[indices[k]!] = resolved[k]!;
    }
    return results;
  });
}

/** Stamp subschema symbols without Object.defineProperties. */
function stampSubschema(
  object: Record<string, any>,
  subschema: Subschema,
  errors?: readonly any[],
): void {
  (object as any)[OBJECT_SUBSCHEMA_SYMBOL] = subschema;
  if ((object as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] == null) {
    // Per-object map: mergeFields writes responseKey -> subschema entries.
    (object as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] = Object.create(null);
  }
  if ((object as any)[UNPATHED_ERRORS_SYMBOL] == null) {
    (object as any)[UNPATHED_ERRORS_SYMBOL] = errors?.length ? [...errors] : [];
  } else if (errors?.length) {
    (object as any)[UNPATHED_ERRORS_SYMBOL] = [...errors];
  }
}

/**
 * Concrete root/list payloads omit planner-injected `__typename` in the outbound
 * query; stamp the known object type so later entity hops can match parents.
 */
function stampConcreteTypename(value: any, returnType: GraphQLOutputType): void {
  const named = getNamedType(returnType);
  if (!isObjectType(named)) {
    return;
  }
  if (value == null) {
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      stampConcreteTypename(item, named);
    }
    return;
  }
  if (typeof value === 'object' && value.__typename == null) {
    value.__typename = named.name;
  }
}

/**
 * Locate subgraph / plugin errors onto the gateway root field path (classic
 * checkResultAndHandleErrors parity). Preserve plugin extensions (COST_*).
 */
function locateRootFieldErrors(
  errors: readonly GraphQLError[],
  responseKey: string,
  fieldNode: FieldNode,
  /** Merge-key leaves to skip when expanding whole-root errors (keep `fail`, skip `id`). */
  skipLeafKeys: readonly string[] = [],
): GraphQLError[] {
  const leafKeys = (
    fieldNode.selectionSet ? leafResponseKeysFromSelection(fieldNode.selectionSet) : []
  ).filter(k => !skipLeafKeys.includes(k));
  const expandWholeRootError = (gqlError: GraphQLError): GraphQLError[] => {
    // Shared-root Parallel / typeMerging: only expand onto payload leaves when
    // this hop has merge keys (`skipLeafKeys`) — e.g. throw at `[userById]` →
    // `['userById','fail']`, not `['userById','id']`. Plain root fetches
    // (OpenAPI/connect) keep a single error at `[responseKey]`.
    if (
      skipLeafKeys.length > 0 &&
      leafKeys.length &&
      (!gqlError.path?.length || gqlError.path.length === 1)
    ) {
      return leafKeys.map(
        leaf =>
          new GraphQLError(gqlError.message, {
            originalError: gqlError,
            nodes: gqlError.nodes,
            source: gqlError.source,
            positions: gqlError.positions,
            path: [responseKey, leaf],
            extensions: gqlError.extensions,
          }),
      );
    }
    return [
      new GraphQLError(gqlError.message, {
        originalError: gqlError,
        nodes: gqlError.nodes,
        source: gqlError.source,
        positions: gqlError.positions,
        path: [responseKey],
        extensions: gqlError.extensions,
      }),
    ];
  };
  return errors.flatMap(error => {
    const gqlError =
      error instanceof GraphQLError
        ? error
        : new GraphQLError(
            typeof (error as any)?.message === 'string' ? (error as any).message : String(error),
            {
              path: Array.isArray((error as any)?.path) ? (error as any).path : undefined,
              extensions:
                (error as any)?.extensions != null && typeof (error as any).extensions === 'object'
                  ? (error as any).extensions
                  : undefined,
            },
          );
    if (gqlError.path?.length) {
      if (gqlError.path[0] === responseKey) {
        // Already under this root: keep nested paths; expand bare `[responseKey]`.
        if (gqlError.path.length === 1 && leafKeys.length) {
          return expandWholeRootError(gqlError);
        }
        return [gqlError];
      }
      return [relocatedError(gqlError, [responseKey, ...gqlError.path])];
    }
    // Preserve original nodes/locations (often absent for transport errors);
    // attach gateway path — expand onto selected leaves when present.
    return expandWholeRootError(gqlError);
  });
}

/** Build a graphql-js response path linked list from path segments. */
function responsePathFromSegments(
  segments: ReadonlyArray<string | number>,
  leafTypename?: string,
): { prev: any; key: string | number; typename?: string } | undefined {
  let path: { prev: any; key: string | number; typename?: string } | undefined;
  for (let i = 0; i < segments.length; i++) {
    path = {
      prev: path,
      key: segments[i]!,
      typename: i === segments.length - 1 ? leafTypename : undefined,
    };
  }
  return path;
}

/**
 * Keep deeper GraphQLError.path segments under `basePath` when relocating.
 * Prefer `basePath` as a prefix / contiguous subsequence. Fall back to the
 * first (not last) occurrence of the walk leaf so repeated keys
 * (`profile.profile.name`) keep the inner segments — `lastIndexOf` dropped them.
 *
 * When `resultPathSegments` is set (post-`resultPath` extract), strip those
 * consumed projection segments from the source-relative path first so the
 * walk-leaf fallback cannot latch onto an earlier `items.0` index and repeat
 * projected segments under the gateway path.
 */
function errorPathSuffixUnder(
  original: ReadonlyArray<string | number> | undefined,
  basePath: ReadonlyArray<string | number>,
  resultPathSegments?: readonly string[],
): ReadonlyArray<string | number> {
  if (!original?.length || !basePath.length) {
    return [];
  }
  let path: ReadonlyArray<string | number> = original;
  if (resultPathSegments?.length) {
    // Prefer stripping after the known gateway/delegation prefix (`basePath`)
    // so an aliased root that shares a name with `resultPath` is not removed
    // (e.g. `profile.projected.profile…` with result:`profile`).
    let stripped = false;
    for (let start = 0; start <= original.length - basePath.length; start++) {
      if (!basePath.every((seg, i) => original[start + i] === seg)) {
        continue;
      }
      const afterBase = start + basePath.length;
      if (
        afterBase + resultPathSegments.length <= original.length &&
        resultPathSegments.every((seg, i) => String(original[afterBase + i]) === seg)
      ) {
        path = [
          ...original.slice(0, afterBase),
          ...original.slice(afterBase + resultPathSegments.length),
        ];
        stripped = true;
        break;
      }
    }
    if (!stripped) {
      // Source-relative paths often omit the gateway prefix — first match.
      for (let start = 0; start <= original.length - resultPathSegments.length; start++) {
        if (resultPathSegments.every((seg, i) => String(original[start + i]) === seg)) {
          path = [
            ...original.slice(0, start),
            ...original.slice(start + resultPathSegments.length),
          ];
          break;
        }
      }
    }
  }
  if (path.length > basePath.length && basePath.every((seg, i) => path[i] === seg)) {
    return path.slice(basePath.length);
  }
  for (let start = 0; start <= path.length - basePath.length; start++) {
    if (basePath.every((seg, i) => path[start + i] === seg)) {
      return path.slice(start + basePath.length);
    }
  }
  // Source-relative paths (post-`resultPath` extract) often share only the
  // walk leaf with the gateway path — take the suffix after its first hit.
  const walkLeaf = basePath[basePath.length - 1]!;
  const idx = path.indexOf(walkLeaf);
  if (idx >= 0 && idx < path.length - 1) {
    return path.slice(idx + 1);
  }
  return [];
}

/**
 * `delegateToSchema` / checkResultAndHandleErrors embeds GraphQLError leaves in
 * the returned object tree. Classic graphql-js completion reports those; the
 * backbone projects them to `null` without touching `ctx.errors`. Lift them out
 * so nested Island errors (Booking.error under Property.bookings) surface.
 */
function harvestEmbeddedErrors(
  value: any,
  path: ReadonlyArray<string | number>,
  errors: Error[],
  seen: WeakSet<object> = new WeakSet(),
  /**
   * When true, always relocate errors onto `path` (ignore GraphQLError.path).
   * Used after `extractResolveToResult` so pre-extraction paths (e.g. `items.0`)
   * do not leak into the gateway response path.
   */
  relocateToPath = false,
  /** Consumed `@resolveTo(result:)` segments; strip before suffix fallback. */
  resultPathSegments?: readonly string[],
): any {
  if (value == null) {
    return value;
  }
  if (value instanceof Error) {
    if (value instanceof GraphQLError) {
      let relocatedPath: ReadonlyArray<string | number> = path;
      if (relocateToPath) {
        // Null-bubbled errors keep a deeper original path (e.g. profile.name
        // while the value sits at profile). Preserve that suffix under the
        // walk path so fan-out does not stop at the nullable ancestor.
        const suffix = errorPathSuffixUnder(value.path, path, resultPathSegments);
        if (suffix.length) {
          relocatedPath = [...path, ...suffix];
        }
      }
      errors.push(
        relocateToPath || !value.path?.length
          ? new GraphQLError(value.message, {
              originalError: value.originalError ?? value,
              nodes: value.nodes,
              source: value.source,
              positions: value.positions,
              path: relocatedPath,
              extensions: value.extensions,
            })
          : value,
      );
    } else {
      errors.push(
        new GraphQLError(value.message, {
          originalError: value,
          path: path as ReadonlyArray<string | number>,
        }),
      );
    }
    return null;
  }
  if (typeof value === 'object') {
    // Stack-only cycle guard: shared records at different response positions
    // must each harvest their own errors (e.g. `[shared, shared]`).
    if (seen.has(value)) {
      return value;
    }
    seen.add(value);
  }
  try {
    if (Array.isArray(value)) {
      // Copy-on-write: never assign into resolver-owned / frozen arrays.
      let out: any[] | null = null;
      for (let i = 0; i < value.length; i++) {
        const next = harvestEmbeddedErrors(
          value[i],
          [...path, i] as Array<string | number>,
          errors,
          seen,
          relocateToPath,
          resultPathSegments,
        );
        if (next !== value[i]) {
          if (!out) {
            out = value.slice();
          }
          out[i] = next;
        }
      }
      return out ?? value;
    }
    if (typeof value === 'object') {
      // Only walk plain / ExternalObject records — skip Date, Buffer, etc.
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        return value;
      }
      // Copy-on-write: frozen resolver records must not be mutated in place.
      let out: Record<string, any> | null = null;
      for (const key of Object.keys(value as object)) {
        const next = harvestEmbeddedErrors(
          value[key],
          [...path, key] as Array<string | number>,
          errors,
          seen,
          relocateToPath,
          resultPathSegments,
        );
        if (next !== value[key]) {
          if (!out) {
            out = Object.assign(Object.create(null), value) as Record<string, any>;
          }
          out[key] = next;
        }
      }
      return out ?? value;
    }
    return value;
  } finally {
    if (typeof value === 'object' && value != null) {
      seen.delete(value);
    }
  }
}

function isGraphQLErrorLike(err: unknown): err is GraphQLError {
  return (
    err instanceof GraphQLError ||
    (typeof err === 'object' &&
      err != null &&
      typeof (err as { message?: unknown }).message === 'string' &&
      'extensions' in err)
  );
}

/**
 * Preserve GraphQLError extensions from onSubgraphExecute plugins (demand
 * control COST_*). Only synthesize DOWNSTREAM_SERVICE_ERROR for unknown throws.
 */
function errorFromFetchThrow(
  err: unknown,
  subschema: Subschema,
  responseKey: string,
  fieldNode?: FieldNode,
): GraphQLError {
  if (err instanceof GraphQLError || isGraphQLErrorLike(err)) {
    const gqlErr = err as GraphQLError;
    return new GraphQLError(gqlErr.message, {
      originalError: gqlErr instanceof Error ? gqlErr : undefined,
      nodes: gqlErr.nodes?.length ? gqlErr.nodes : fieldNode ? [fieldNode] : undefined,
      source: gqlErr.source,
      positions: gqlErr.positions,
      path: gqlErr.path?.length ? gqlErr.path : [responseKey],
      extensions: gqlErr.extensions,
    });
  }
  return new GraphQLError(err instanceof Error ? err.message : String(err), {
    originalError: err instanceof Error ? err : undefined,
    nodes: fieldNode ? [fieldNode] : undefined,
    path: [responseKey],
    extensions: {
      code: 'DOWNSTREAM_SERVICE_ERROR',
      serviceName: subschema.name,
    },
  });
}

/**
 * Mutation serial parity: after a root completed as null, skip later hops when
 * the root field is non-null (Fetch + root Island). Includes completed null
 * without downstream errors (nullable subgraph field under NonNull gateway).
 * Missing keys (root not written yet) must not abort.
 */
function maybeAbortMutationAfterNullifiedRoot(
  ctx: BackboneExecutionContext,
  responseKey: string,
  fieldName: string,
): void {
  if (ctx.operation.operation !== 'mutation') {
    return;
  }
  // Present-and-null only. `key in data` distinguishes completed null from
  // an unwritten root (undefined), which must not stop later mutation roots.
  if (!(responseKey in ctx.data) || ctx.data[responseKey] != null) {
    return;
  }
  const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
  const fieldDef = rootType.getFields()[fieldName];
  if (fieldDef && !isNullableType(fieldDef.type)) {
    ctx.abortRemainingHops = true;
  }
}

/**
 * Leaf response keys under a merge hop selection (skip __typename).
 * Walks inline fragments: coalesced covering-type Fetches wrap more-specific
 * fields in `... on Concrete { … }`, and pathless contextual rejections must
 * still expand onto those nested response keys (including aliases).
 *
 * When `runtimeTypeName` is set, typed fragments that do not apply to that
 * runtime (e.g. `... on Book` under a Movie parent) are skipped so a mixed
 * covering Fetch does not report Book-only leaves on a Movie path.
 */
function leafResponseKeysFromSelection(
  selectionSet: SelectionSetNode,
  schema?: GraphQLSchema,
  runtimeTypeName?: string,
): string[] {
  const keys: string[] = [];
  const fragmentApplies = (typeConditionName: string): boolean => {
    if (runtimeTypeName == null) {
      return true;
    }
    if (runtimeTypeName === typeConditionName) {
      return true;
    }
    const runtime = schema?.getType(runtimeTypeName);
    const condition = schema?.getType(typeConditionName);
    return (
      schema != null &&
      runtime != null &&
      condition != null &&
      isObjectType(runtime) &&
      isTypeSubTypeOf(schema, runtime, condition)
    );
  };
  const visit = (selections: readonly SelectionNode[]) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        if (sel.name.value !== '__typename') {
          keys.push(sel.alias?.value ?? sel.name.value);
        }
        continue;
      }
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        if (sel.typeCondition && !fragmentApplies(sel.typeCondition.name.value)) {
          continue;
        }
        visit(sel.selectionSet.selections);
      }
      // Named fragment spreads are not used on planned entity-hop selection
      // sets (coalesce wraps concretes in inline fragments).
    }
  };
  visit(selectionSet.selections);
  return keys;
}

/**
 * When an entity merge returns/throws Error, stamp one GraphQLError per requested
 * leaf at `[...flattenPath, leaf]` — classic mergeFields puts the Error on each
 * response key so resolveExternalValue can surface it at the right path.
 */
function pushMergeFailureErrors(
  ctx: BackboneExecutionContext,
  err: unknown,
  flattenPath: PathSegment[],
  selectionSet: SelectionSetNode,
): void {
  const leaves = leafResponseKeysFromSelection(selectionSet, ctx.schema);
  const targets = leaves.length ? leaves : [flattenPath.at(-1)].filter(x => x != null);
  const message = err instanceof Error ? err.message : String(err);
  const gqlErr = err instanceof GraphQLError ? err : undefined;
  for (const leaf of targets) {
    const path = [...flattenPath, leaf as string | number];
    ctx.errors.push(
      new GraphQLError(message, {
        originalError: err instanceof Error ? err : undefined,
        // Keep subgraph locations/nodes (proxies errors on object).
        nodes: gqlErr?.nodes,
        source: gqlErr?.source,
        positions: gqlErr?.positions,
        path,
        extensions: gqlErr?.extensions,
      }),
    );
  }
}

function formatSubschemaLabel(subschema: Subschema | undefined, fallback: string): string {
  const name = subschema?.name;
  if (name) {
    return `subschema "${name}"`;
  }
  return fallback;
}

function printPathAsQuerySelection(path: ReadonlyArray<string | number>): string {
  const fields = path.filter((segment): segment is string => typeof segment === 'string');
  if (fields.length === 0) {
    return '{\n}';
  }
  const lines: string[] = ['{'];
  for (let i = 0; i < fields.length; i++) {
    const pad = '  '.repeat(i + 1);
    if (i === fields.length - 1) {
      lines.push(`${pad}${fields[i]}`);
    } else {
      lines.push(`${pad}${fields[i]} {`);
    }
  }
  for (let i = fields.length - 1; i >= 1; i--) {
    lines.push(`${'  '.repeat(i)}}`);
  }
  lines.push('}');
  return lines.join('\n');
}

/** Key field names from a merge selectionSet (`{ email }` → `['email']`). */
function mergeKeyFieldNames(selectionSet: SelectionSetNode | undefined): string[] {
  if (!selectionSet) {
    return [];
  }
  const names: string[] = [];
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
      names.push(sel.name.value);
    }
  }
  return names;
}

/**
 * True when every merge-key leaf was selected onto `parent` (runtime
 * satisfiability). Explicit `null` counts as present (federation null-keys:
 * intermediate entity returned null) so downstream hops skip silently.
 * Missing keys (`!(key in parent)`) → leftover hop would send
 * `email: undefined` and produce a variable error instead of SATISFIABILITY_ERROR.
 */
function parentHasMergeKeys(parent: Record<string, any>, keyFields: readonly string[]): boolean {
  for (const key of keyFields) {
    if (!(key in parent)) {
      return false;
    }
  }
  return true;
}

/** True when any merge-key leaf is explicitly null (null-key entity). */
function parentHasNullMergeKey(parent: Record<string, any>, keyFields: readonly string[]): boolean {
  for (const key of keyFields) {
    if (key in parent && parent[key] == null) {
      return true;
    }
  }
  return false;
}

/**
 * When an entity hop resolves to null, stamp merge-key / leaf fields from that
 * hop as `null` on the parent so later hops see explicit null-keys (not "never
 * fetched") and skip without SATISFIABILITY_ERROR.
 */
function markNullEntityKeys(
  parent: Record<string, any>,
  hopSubschema: Subschema,
  entityTypeName: string,
  stitchingInfo: StitchingInfo | undefined,
  hopSelectionSet?: SelectionSetNode,
): void {
  const names = new Set<string>();
  const info = stitchingInfo?.mergedTypes[entityTypeName];
  if (info) {
    for (const name of mergeKeyFieldNames(info.selectionSets.get(hopSubschema))) {
      names.add(name);
    }
    for (const ss of info.selectionSets.values()) {
      for (const name of mergeKeyFieldNames(ss)) {
        names.add(name);
      }
    }
  }
  const collectLeaves = (selections: readonly SelectionNode[]) => {
    for (const sel of selections) {
      if (sel.kind === Kind.FIELD) {
        if (sel.name.value !== '__typename' && !sel.selectionSet) {
          names.add(sel.name.value);
        }
      } else if (sel.kind === Kind.INLINE_FRAGMENT) {
        collectLeaves(sel.selectionSet.selections);
      }
    }
  };
  if (hopSelectionSet) {
    collectLeaves(hopSelectionSet.selections);
  }
  for (const name of names) {
    if (!(name in parent)) {
      parent[name] = null;
    }
  }
}

function buildSatisfiabilityErrorMessage(args: {
  path: ReadonlyArray<string | number>;
  parentTypeName: string;
  fieldName: string;
  sourceSubschema: Subschema | undefined;
  targetSubschema: Subschema;
  keySelectionSet: SelectionSetNode | undefined;
}): string {
  const { path, parentTypeName, fieldName, sourceSubschema, targetSubschema, keySelectionSet } =
    args;
  const qualifiedField = `${parentTypeName}.${fieldName}`;
  const selection = printPathAsQuerySelection(path);
  const sourceLabel = formatSubschemaLabel(sourceSubschema, 'the current subschema');
  const targetLabel = formatSubschemaLabel(targetSubschema, 'another subschema');
  const keyFields = keySelectionSet
    ? // print-ish: `{ email }` from the stored SelectionSetNode
      `{ ${mergeKeyFieldNames(keySelectionSet).join(' ')} }`
    : `{ }`;
  const reasons = [
    `- cannot find field "${qualifiedField}".`,
    `- cannot move to ${targetLabel} using key fields ${keyFields} of "${parentTypeName}"; the key field(s) cannot be resolved from ${sourceLabel}.`,
  ];
  return (
    `The following field cannot be satisfied by the subschemas:\n` +
    `${selection}\n` +
    `because:\n` +
    `- from ${sourceLabel}:\n` +
    reasons.map(reason => `  ${reason}`).join('\n')
  );
}

/**
 * Unresolvable leftover merge: emit SATISFIABILITY_ERROR per leaf and skip the hop.
 * Returns true when the parent cannot satisfy the target's merge keys.
 */
function emitSatisfiabilityIfUnresolvable(
  ctx: BackboneExecutionContext,
  parent: Record<string, any>,
  hopSubschema: Subschema,
  entityTypeName: string,
  selectionSet: SelectionSetNode,
  flattenPath: PathSegment[],
  mergedTypeInfo: NonNullable<StitchingInfo['mergedTypes'][string]>,
): boolean {
  const keySelection = mergedTypeInfo.selectionSets.get(hopSubschema);
  const keyFields = mergeKeyFieldNames(keySelection);
  if (!keyFields.length || parentHasMergeKeys(parent, keyFields)) {
    return false;
  }
  const sourceSubschema =
    ((parent as any)[OBJECT_SUBSCHEMA_SYMBOL] as Subschema | undefined) ?? undefined;
  // Attribute to client fields only — skip injected merge-key leaves (`email`
  // for a `bio` hop) so the path is `['user','bio']` not `['user','email']`.
  const clientLeaves = leafResponseKeysFromSelection(selectionSet).filter(
    k => !keyFields.includes(k),
  );
  const targets = clientLeaves.length ? clientLeaves : leafResponseKeysFromSelection(selectionSet);
  for (const leaf of targets) {
    const path = [...flattenPath, leaf];
    ctx.errors.push(
      new GraphQLError(
        buildSatisfiabilityErrorMessage({
          path,
          parentTypeName: entityTypeName,
          fieldName: leaf,
          sourceSubschema,
          targetSubschema: hopSubschema,
          keySelectionSet: keySelection,
        }),
        {
          path,
          extensions: { code: 'SATISFIABILITY_ERROR' },
        },
      ),
    );
  }
  return true;
}

/** Local Island resolver throw → GraphQLError on the field path (no serviceName). */
function errorFromIslandThrow(
  err: unknown,
  responseKey: string,
  fieldNode?: FieldNode,
): GraphQLError {
  if (err instanceof GraphQLError || isGraphQLErrorLike(err)) {
    const gqlErr = err as GraphQLError;
    return new GraphQLError(gqlErr.message, {
      originalError: gqlErr instanceof Error ? gqlErr : undefined,
      nodes: gqlErr.nodes?.length ? gqlErr.nodes : fieldNode ? [fieldNode] : undefined,
      source: gqlErr.source,
      positions: gqlErr.positions,
      path: gqlErr.path?.length ? gqlErr.path : [responseKey],
      extensions: gqlErr.extensions,
    });
  }
  return new GraphQLError(err instanceof Error ? err.message : String(err), {
    originalError: err instanceof Error ? err : undefined,
    nodes: fieldNode ? [fieldNode] : undefined,
    path: [responseKey],
  });
}

/** After plan execute: fill missing nullable roots with null; bubble non-null. */
function finalizeRootResult(ctx: BackboneExecutionContext): ExecutionResult {
  const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
  const data: Record<string, any> = { ...ctx.data };
  let nullWhole = false;

  for (const sel of ctx.operation.selectionSet.selections) {
    if (sel.kind !== Kind.FIELD) {
      continue;
    }
    const fieldName = sel.name.value;
    if (fieldName.startsWith('__')) {
      continue;
    }
    const field = rootType.getFields()[fieldName];
    if (!field) {
      continue;
    }
    const responseKey = sel.alias?.value ?? fieldName;
    const hasFieldError = ctx.errors.some(e => {
      const path = (e as GraphQLError).path;
      return !path?.length || path[0] === responseKey;
    });
    const missing = !(responseKey in data) || data[responseKey] === undefined;
    if (missing && hasFieldError) {
      if (!isNullableType(field.type)) {
        nullWhole = true;
      } else {
        data[responseKey] = null;
      }
    } else if (data[responseKey] === null && !isNullableType(field.type)) {
      nullWhole = true;
    }
  }

  // Preserve symbols `{ ...ctx.data }` drops (local-leaf keys + Fetch subschema).
  const localLeafKeys = (ctx.data as any)[LOCAL_ROOT_LEAF_KEYS] as Set<string> | undefined;
  if (localLeafKeys?.size) {
    Object.defineProperty(data, LOCAL_ROOT_LEAF_KEYS, {
      value: localLeafKeys,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  }
  if (OBJECT_SUBSCHEMA_SYMBOL in (ctx.data as object)) {
    (data as any)[OBJECT_SUBSCHEMA_SYMBOL] = (ctx.data as any)[OBJECT_SUBSCHEMA_SYMBOL];
  }
  if (FIELD_SUBSCHEMA_MAP_SYMBOL in (ctx.data as object)) {
    (data as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] = (ctx.data as any)[FIELD_SUBSCHEMA_MAP_SYMBOL];
  }
  if (UNPATHED_ERRORS_SYMBOL in (ctx.data as object)) {
    (data as any)[UNPATHED_ERRORS_SYMBOL] = (ctx.data as any)[UNPATHED_ERRORS_SYMBOL];
  }

  const result: ExecutionResult = {};
  if (nullWhole) {
    result.data = null;
  } else if (Object.keys(data).length || localLeafKeys?.size) {
    result.data = data;
  } else if (!ctx.errors.length) {
    // All root fields skipped via @skip/@include Condition - graphql-js
    // still returns an empty data object.
    result.data = {};
  }
  if (ctx.errors.length) {
    // CRITICAL_ERROR is an internal invariant (e.g. iface-field filter miss /
    // corrupted key). When the path still has an object (even empty), do not
    // leak it - classic never surfaced these next to successful data.
    const clientErrors = ctx.errors.filter(error => {
      if (!(error as GraphQLError).extensions?.[CRITICAL_ERROR]) {
        return true;
      }
      const key = (error as GraphQLError).path?.[0];
      return key == null || data[key as string] == null;
    });
    if (clientErrors.length) {
      result.errors = clientErrors as any;
    }
  }
  // Handoff execute's coerced bag for projection (avoid a second parseValue).
  Object.defineProperty(result, COERCED_VARIABLE_VALUES, {
    value: ctx.variableValues,
    enumerable: false,
    configurable: true,
    writable: true,
  });
  return result;
}

/**
 * Deep-annotate a Fetch payload once so nested objects carry
 * OBJECT_SUBSCHEMA_SYMBOL for later entity hops. `seen` breaks cycles
 * (shared/cow nodes after harvest or merge) — many-plans Node trees
 * otherwise blow the stack in annotateValue.
 */
function annotateValue(
  value: any,
  errors: readonly any[],
  subschema: Subschema,
  seen: WeakSet<object> = new WeakSet(),
): any {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (seen.has(value)) {
    return value;
  }
  seen.add(value);
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      annotateValue(value[i], errors, subschema, seen);
    }
    return value;
  }
  stampSubschema(value, subschema, errors);
  for (const key of Object.keys(value)) {
    const child = value[key];
    if (child != null && typeof child === 'object') {
      annotateValue(child, [], subschema, seen);
    }
  }
  return value;
}

/**
 * Prefer concrete object __typename over @interfaceObject interface names.
 */
function resolveMergedTypename(
  priorTypename: string | undefined,
  resultTypename: string | undefined,
  schema: GraphQLSchema,
): string | undefined {
  if (!resultTypename) {
    return priorTypename;
  }
  if (!priorTypename || priorTypename === resultTypename) {
    return resultTypename;
  }
  const priorType = schema.getType(priorTypename);
  const resultType = schema.getType(resultTypename);
  if (isObjectType(priorType) && isInterfaceType(resultType)) {
    return priorTypename;
  }
  if (isInterfaceType(priorType) && isObjectType(resultType)) {
    return resultTypename;
  }
  return resultTypename;
}

/**
 * Shareable-list entity follow-ups (partial-union-complex): index-merging
 * `[Common, OnlyA]` with `[Common, OnlyB]` flips typenames. Prefer the
 * already-resolved list — keep parent length, and on conflicting __typename
 * keep the first-writer object.
 */
function mergeShareableArrays(existing: any[], incoming: any[]): any[] {
  const out: any[] = new Array(existing.length);
  for (let i = 0; i < existing.length; i++) {
    const left = existing[i];
    const right = incoming[i];
    if (right == null) {
      out[i] = left;
      continue;
    }
    if (left == null) {
      out[i] = right;
      continue;
    }
    // Exclusive union members (OnlyA ↔ OnlyB): keep first-writer. Do not apply
    // this to entity hops — interfaceObject returns the interface name while the
    // parent may already carry a concrete __typename (Store vs Location).
    if (
      left != null &&
      right != null &&
      typeof left === 'object' &&
      typeof right === 'object' &&
      !Array.isArray(left) &&
      !Array.isArray(right)
    ) {
      const lt = (left as any).__typename;
      const rt = (right as any).__typename;
      if (lt != null && rt != null && lt !== rt) {
        out[i] = left;
        continue;
      }
    }
    out[i] = mergeEntityValues(left, right);
  }
  return out;
}

/** Deep-merge entity payloads while protecting first-writer shareable lists. */
function mergeEntityValues(existing: any, incoming: any): any {
  if (existing == null) {
    return incoming;
  }
  if (incoming == null) {
    return existing;
  }
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    return existing.length ? mergeShareableArrays(existing, incoming) : incoming;
  }
  if (
    typeof existing === 'object' &&
    typeof incoming === 'object' &&
    !Array.isArray(existing) &&
    !Array.isArray(incoming)
  ) {
    // Cast through Record — after `typeof === 'object'`, indexing the narrowed
    // `object` type with Object.keys strings hits TS2538 (symbol index).
    const left = existing as Record<string, any>;
    const right = incoming as Record<string, any>;
    const lt = left.__typename as string | undefined;
    const rt = right.__typename as string | undefined;
    const out: Record<string, any> = { ...left };
    for (const key of Object.keys(right)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      if (key === '__typename') {
        // Prefer an already-resolved concrete typename over interfaceObject.
        out[key] = lt ?? rt;
        continue;
      }
      out[key] = mergeEntityValues(left[key], right[key]);
    }
    if (lt != null) {
      out.__typename = lt;
    } else if (rt != null) {
      out.__typename = rt;
    }
    return out;
  }
  return incoming;
}

/**
 * Light entity merge - Hive `mergeFlattenEntities`:
 * `Object.assign(target, mergeDeep([target, entity]))` for nested payloads;
 * leaf-only hops skip mergeDeep and assign fields directly.
 *
 * When `ctx.entityForks` lists forks of `parent` (contextual hops), the same
 * resolver payload is merged into every reachable fork — including chains
 * (`bag0 → bag1 → bag2`) so a delayed ordinary Fetch that captured `bag0`
 * still updates the live clone.
 */
function mergeEntityIntoParent(
  parent: Record<string, any>,
  resolverResult: Record<string, any>,
  schema: GraphQLSchema,
  subschema: Subschema,
  ctx?: BackboneExecutionContext,
): void {
  mergeEntityIntoParentOne(parent, resolverResult, schema, subschema);
  const forksMap = ctx?.entityForks;
  if (!forksMap) {
    return;
  }
  const seen = new Set<Record<string, any>>([parent]);
  const queue = [...(forksMap.get(parent) ?? [])];
  while (queue.length) {
    const fork = queue.shift()!;
    if (seen.has(fork)) {
      continue;
    }
    seen.add(fork);
    mergeEntityIntoParentOne(fork, resolverResult, schema, subschema);
    const next = forksMap.get(fork);
    if (next?.length) {
      queue.push(...next);
    }
  }
}

function mergeEntityIntoParentOne(
  parent: Record<string, any>,
  resolverResult: Record<string, any>,
  schema: GraphQLSchema,
  subschema: Subschema,
): void {
  let hasNested = false;
  for (const key in resolverResult) {
    if (key === '__typename') {
      continue;
    }
    const v = resolverResult[key];
    if (v != null && typeof v === 'object') {
      hasNested = true;
      break;
    }
  }
  const priorTypename = parent.__typename as string | undefined;
  const resultTypename = resolverResult.__typename as string | undefined;
  if (!hasNested) {
    for (const key in resolverResult) {
      if (
        key === '__proto__' ||
        key === 'constructor' ||
        key === 'prototype' ||
        key === '__typename'
      ) {
        continue;
      }
      parent[key] = resolverResult[key];
    }
    parent.__typename = resolveMergedTypename(priorTypename, resultTypename, schema);
    stampSubschema(parent, subschema);
    return;
  }
  // Nested: first-writer shareable lists + deep merge (avoid mergeDeep array
  // replace/concat that flips OnlyA ↔ OnlyB under shareable paths).
  const merged = mergeEntityValues(parent, resolverResult) as Record<string, any>;
  Object.assign(parent, merged);
  parent.__typename = resolveMergedTypename(
    priorTypename,
    merged.__typename as string | undefined,
    schema,
  );
  stampSubschema(parent, subschema);
  // Annotate fresh nested objects from the hop so later entity hops can find
  // OBJECT_SUBSCHEMA_SYMBOL on children.
  for (const key in resolverResult) {
    if (key === '__typename') {
      continue;
    }
    const v = parent[key];
    if (v != null && typeof v === 'object') {
      annotateValue(v, [], subschema);
    }
  }
}

/**
 * Merge Parallel shared-root Fetch results into one object/list. Preserves
 * external-object symbols from the left-hand side when both sides are objects.
 */
function mergeRootValues(existing: any, incoming: any): any {
  if (existing == null) {
    return incoming;
  }
  if (incoming == null) {
    return existing;
  }
  if (Array.isArray(existing) && Array.isArray(incoming)) {
    const len = Math.max(existing.length, incoming.length);
    const out: any[] = new Array(len);
    for (let i = 0; i < len; i++) {
      out[i] = mergeRootValues(existing[i], incoming[i]);
    }
    return out;
  }
  if (
    typeof existing === 'object' &&
    typeof incoming === 'object' &&
    !Array.isArray(existing) &&
    !Array.isArray(incoming)
  ) {
    // mergeDeep drops non-enumerable symbols unless asked; shared-root Parallel
    // must keep ExternalObject annotations so alias-aware gateway resolvers run.
    // Do not merge symbols via mergeDeep — Subschema graphs are cyclic.
    const merged = mergeDeep([existing, incoming], false, true, true);
    if (merged && typeof merged === 'object') {
      const sourceSub =
        (existing as any)[OBJECT_SUBSCHEMA_SYMBOL] ?? (incoming as any)[OBJECT_SUBSCHEMA_SYMBOL];
      if (sourceSub) {
        const leftErrors = (existing as any)[UNPATHED_ERRORS_SYMBOL] as any[] | undefined;
        const rightErrors = (incoming as any)[UNPATHED_ERRORS_SYMBOL] as any[] | undefined;
        const errors =
          leftErrors?.length || rightErrors?.length
            ? [...(leftErrors ?? []), ...(rightErrors ?? [])]
            : [];
        stampSubschema(merged, sourceSub, errors);
      } else if ((merged as any)[UNPATHED_ERRORS_SYMBOL] == null) {
        // Still mark as external so defaultMergedResolver reads alias keys.
        (merged as any)[UNPATHED_ERRORS_SYMBOL] = [];
      }
      const leftMap = (existing as any)[FIELD_SUBSCHEMA_MAP_SYMBOL];
      const rightMap = (incoming as any)[FIELD_SUBSCHEMA_MAP_SYMBOL];
      if (leftMap || rightMap) {
        (merged as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] = {
          ...rightMap,
          ...leftMap,
        };
      }
    }
    return merged;
  }
  return incoming;
}

/** Drop @skip/@include - already evaluated at plan time. */

function collectUsedVariableNames(node: SelectionNode): Set<string> {
  const used = new Set<string>();
  visit(node, {
    Variable(v) {
      used.add(v.name.value);
    },
  });
  return used;
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Map `_nullable_id` / `_nonNullable_id` response keys back to `id`.
 *
 * Preserves shared object identity: when the same plain object / array appears
 * at multiple response positions (subgraph returned one shared ref), the
 * unwrapped tree keeps one shared copy so contextual hops can detect the
 * shared parent and fork. A fresh WeakMap is used per root call.
 *
 * When `type` is provided, leaf values (scalars / enums / JSON scalars) are
 * left untouched so payload keys like `message` / `extensions` are not
 * rewritten as if they were nullability aliases.
 */
function unwrapNullabilityAliases(
  value: any,
  seen?: WeakMap<object, any>,
  type?: GraphQLOutputType | null,
): any {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  const cache = seen ?? new WeakMap<object, any>();
  const cached = cache.get(value);
  if (cached !== undefined) {
    return cached;
  }

  let effectiveType = type ?? undefined;
  while (effectiveType && isNonNullType(effectiveType)) {
    effectiveType = effectiveType.ofType;
  }

  if (Array.isArray(value)) {
    const itemType = effectiveType && isListType(effectiveType) ? effectiveType.ofType : undefined;
    const out: any[] = [];
    // Register before recursing so cycles / shared tails reuse this array.
    cache.set(value, out);
    for (const item of value) {
      out.push(unwrapNullabilityAliases(item, cache, itemType));
    }
    return out;
  }
  // Date/Buffer/ObjectId: Object.entries is empty → would become `{}`.
  if (!isPlainObject(value)) {
    return value;
  }
  // Leaf (incl. custom / JSON scalars): keep wire keys as-is.
  if (effectiveType && isLeafType(getNamedType(effectiveType))) {
    return value;
  }

  const named = effectiveType ? getNamedType(effectiveType) : undefined;
  const objectFields =
    named && (isObjectType(named) || isInterfaceType(named)) ? named.getFields() : undefined;

  const out: Record<string, any> = {};
  cache.set(value, out);
  for (const [key, v] of Object.entries(value)) {
    const unwrapped = key.startsWith('_nullable_')
      ? key.slice('_nullable_'.length)
      : key.startsWith('_nonNullable_')
        ? key.slice('_nonNullable_'.length)
        : key;
    const fieldType = objectFields?.[unwrapped]?.type;
    out[unwrapped] = unwrapNullabilityAliases(v, cache, fieldType);
  }
  return out;
}

function ensureUsedVariableValues(
  names: Iterable<string>,
  variableValues: Record<string, any>,
  variableDefaults?: Record<string, any>,
): void {
  for (const name of names) {
    ensureVariableValue(variableValues, name, variableDefaults);
  }
}

function collectEntitiesAtPath(data: any, path: PathSegment[]): Array<Record<string, any>> {
  return collectEntitiesWithAncestorsAtPath(data, path).map(e => e.entity);
}

/**
 * Like {@link collectEntitiesAtPath} but retains each entity's concrete gateway
 * path (with list indices) for error remapping on batched merges.
 */
function collectEntitiesAtPathWithPaths(
  data: any,
  path: PathSegment[],
): Array<{ entity: Record<string, any>; gatewayPath: Array<string | number> }> {
  return collectEntitiesWithAncestorsAtPath(data, path).map(e => ({
    entity: e.entity,
    gatewayPath: e.gatewayPath,
  }));
}

function collectEntitiesWithAncestorsAtPath(
  data: any,
  path: PathSegment[],
): Array<{ entity: Record<string, any>; ancestors: object[]; gatewayPath: PathSegment[] }> {
  type Frame = { value: any; ancestors: object[]; gatewayPath: PathSegment[] };
  let current: Frame[] = [{ value: data, ancestors: [], gatewayPath: [] }];
  for (const segment of path) {
    const next: Frame[] = [];
    for (const frame of current) {
      const item = frame.value;
      if (item == null) {
        continue;
      }
      if (typeof segment === 'number') {
        if (Array.isArray(item)) {
          const el = item[segment];
          if (el != null) {
            next.push({
              value: el,
              ancestors: typeof item === 'object' ? [...frame.ancestors, item] : frame.ancestors,
              gatewayPath: [...frame.gatewayPath, segment],
            });
          }
        }
        continue;
      }
      const value = item[segment];
      if (Array.isArray(value)) {
        for (let index = 0; index < value.length; index++) {
          const el = value[index];
          if (el != null && typeof el === 'object') {
            next.push({
              value: el,
              ancestors: typeof item === 'object' ? [...frame.ancestors, item] : frame.ancestors,
              gatewayPath: [...frame.gatewayPath, segment, index],
            });
          }
        }
      } else if (value != null && typeof value === 'object') {
        next.push({
          value,
          ancestors: typeof item === 'object' ? [...frame.ancestors, item] : frame.ancestors,
          gatewayPath: [...frame.gatewayPath, segment],
        });
      } else if (value != null && typeof item === 'object') {
        const promoted: Record<string, any> = {};
        item[segment] = promoted;
        next.push({
          value: promoted,
          ancestors: [...frame.ancestors, item],
          gatewayPath: [...frame.gatewayPath, segment],
        });
      }
    }
    current = next;
  }
  return current
    .filter(f => f.value != null && typeof f.value === 'object')
    .map(f => ({
      entity: f.value as Record<string, any>,
      ancestors: f.ancestors,
      gatewayPath: f.gatewayPath,
    }));
}

/** Parent object plus its concrete gateway path (list indices included). */
type ParentWithGatewayPath = {
  parent: Record<string, any>;
  gatewayPath: Array<string | number>;
};

/** Allocate a collision-free merge-arg variable name (master uses `_stitch_*`). */
function mergeVariableName(argName: string, reservedVariableNames?: ReadonlySet<string>): string {
  if (!reservedVariableNames?.has(argName)) {
    return argName;
  }
  let i = 0;
  let candidate: string;
  do {
    candidate = i === 0 ? `_stitch_${argName}` : `_stitch_${argName}_${i}`;
    i++;
  } while (reservedVariableNames.has(candidate));
  return candidate;
}

/** Remap `argsFromKeys` output keys onto {@link mergeVariableName}. */
function remapMergeArgsToVariables(
  args: Record<string, any>,
  reservedVariableNames?: ReadonlySet<string>,
): Record<string, any> {
  const out: Record<string, any> = Object.create(null);
  for (const [name, value] of Object.entries(args)) {
    out[mergeVariableName(name, reservedVariableNames)] = value;
  }
  return out;
}

type ContextLocatedEntity = {
  entity: Record<string, any>;
  ancestors: object[];
  /** Concrete gateway response path to this entity (includes list indices). */
  gatewayPath: PathSegment[];
  groupKey: string;
  contextVars: Record<string, unknown>;
};

type ContextGroupPrep = {
  items: ContextLocatedEntity[];
  keys: any[];
  parentKeyIndex: number[];
  contextVars: Record<string, unknown>;
};

/**
 * Shallow-clone an entity at `gatewayPath` so distinct context groups do not
 * share a writable object. Copies ExternalObject annotation symbols.
 * Registers the fork under `ctx.entityForks` so later ordinary merges into the
 * source also reach this position.
 *
 * Containers along `gatewayPath` are copy-on-write so a shared nested array
 * (two parents referencing the same list) is not overwritten for every
 * position that uses that array.
 */
function forkEntityAtGatewayPath(
  root: Record<string, any>,
  gatewayPath: PathSegment[],
  entity: Record<string, any>,
  ctx?: BackboneExecutionContext,
): Record<string, any> {
  const fork: Record<string, any> = { ...entity };
  // PLAN_RESOLVED_KEYS is non-enumerable — spread does not copy it. Without the
  // marker a later dual-write on the fork replaces instead of mergeRootValues.
  copyPlanResolvedFields(entity, fork);
  if (OBJECT_SUBSCHEMA_SYMBOL in entity) {
    fork[OBJECT_SUBSCHEMA_SYMBOL as any] = (entity as any)[OBJECT_SUBSCHEMA_SYMBOL];
  }
  if (FIELD_SUBSCHEMA_MAP_SYMBOL in entity) {
    fork[FIELD_SUBSCHEMA_MAP_SYMBOL as any] = {
      ...((entity as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] ?? Object.create(null)),
    };
  }
  if (UNPATHED_ERRORS_SYMBOL in entity) {
    fork[UNPATHED_ERRORS_SYMBOL as any] = [...((entity as any)[UNPATHED_ERRORS_SYMBOL] ?? [])];
  }
  if (ctx) {
    if (!ctx.entityForks) {
      ctx.entityForks = new WeakMap();
    }
    const list = ctx.entityForks.get(entity);
    if (list) {
      list.push(fork);
    } else {
      ctx.entityForks.set(entity, [fork]);
    }
  }
  if (!gatewayPath.length) {
    return fork;
  }
  let cur: any = root;
  for (let i = 0; i < gatewayPath.length - 1; i++) {
    const seg = gatewayPath[i]!;
    const child = cur[seg];
    if (child == null) {
      return fork;
    }
    // Copy-on-write: clone each container so sibling paths that shared this
    // array/object keep their original reference.
    let clone: any;
    if (Array.isArray(child)) {
      clone = child.slice();
    } else if (typeof child === 'object') {
      clone = { ...child };
      // PLAN_RESOLVED_KEYS is non-enumerable — same as the leaf fork above.
      // Without it a later dual-write on this ancestor clone replaces instead
      // of merging (e.g. loses author.id written before the contextual fork).
      copyPlanResolvedFields(child, clone);
      if (OBJECT_SUBSCHEMA_SYMBOL in child) {
        clone[OBJECT_SUBSCHEMA_SYMBOL as any] = (child as any)[OBJECT_SUBSCHEMA_SYMBOL];
      }
      if (FIELD_SUBSCHEMA_MAP_SYMBOL in child) {
        clone[FIELD_SUBSCHEMA_MAP_SYMBOL as any] = {
          ...((child as any)[FIELD_SUBSCHEMA_MAP_SYMBOL] ?? Object.create(null)),
        };
      }
      if (UNPATHED_ERRORS_SYMBOL in child) {
        clone[UNPATHED_ERRORS_SYMBOL as any] = [...((child as any)[UNPATHED_ERRORS_SYMBOL] ?? [])];
      }
      // Register ancestor clones as forks of the pre-COW object. An ordinary
      // Fetch that captured the ancestor before this clone must still reach
      // the live gateway path when it merges (only the leaf entity fork was
      // registered above).
      if (ctx) {
        if (!ctx.entityForks) {
          ctx.entityForks = new WeakMap();
        }
        const ancestorForks = ctx.entityForks.get(child);
        if (ancestorForks) {
          ancestorForks.push(clone);
        } else {
          ctx.entityForks.set(child, [clone]);
        }
      }
    } else {
      return fork;
    }
    cur[seg] = clone;
    cur = clone;
  }
  cur[gatewayPath[gatewayPath.length - 1]!] = fork;
  return fork;
}

function normalizeExecutorRejection(err: unknown): Error {
  if (err instanceof Error) {
    return err;
  }
  return new GraphQLError(err == null ? 'Contextual subgraph request failed' : String(err));
}

/**
 * Federation `@fromContext` entity hop: group entities by distinct context
 * value tuples. Nullable context args alias `_entities_N` into one request;
 * non-null args keep one request per group (serial path).
 */
function tryExecuteEntitiesBatchWithContext(
  node: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  hopSubschema: Subschema,
  ctx: BackboneExecutionContext,
): MaybePromise<void> | undefined {
  const typeName = node.entityTypeName!;
  const contextArguments = node.contextArguments!;
  const entry = getBatchedMergeEntry(hopSubschema, typeName);
  if (!entry) {
    // Contextual Fetch without a batched merge entry must not complete
    // silently — dependents would run without entity hydration. Surface an
    // explicit relocated error on every matched parent path.
    const missing = new GraphQLError(`No batched merge entry for contextual Fetch on ${typeName}`);
    let matched = 0;
    for (const path of node.flattenPaths ?? []) {
      for (const locatedEntity of collectEntitiesWithAncestorsAtPath(ctx.data, path)) {
        if (!matchEntityParent(locatedEntity.entity, typeName, ctx.schema)) {
          continue;
        }
        matched++;
        pushContextEntityError(
          ctx,
          missing,
          {
            ...locatedEntity,
            groupKey: '',
            contextVars: {},
          },
          node.selectionSet,
        );
      }
    }
    return matched > 0 ? Promise.resolve() : undefined;
  }
  const located: ContextLocatedEntity[] = [];
  /** First context groupKey seen for each entity object identity. */
  const seenContextByEntity = new Map<Record<string, any>, string>();
  let matchedEntityCount = 0;
  for (const path of node.flattenPaths ?? []) {
    for (const locatedEntity of collectEntitiesWithAncestorsAtPath(ctx.data, path)) {
      let { entity, ancestors, gatewayPath } = locatedEntity;
      if (!matchEntityParent(entity, typeName, ctx.schema)) {
        continue;
      }
      matchedEntityCount++;
      const contextVars: Record<string, unknown> = {};
      // Per provider occurrence on this entity path: sequential bridges on the
      // same ancestor share allocation (x then x_1); User vs Cart do not.
      const allocatedBridgeKeysByProvider = new Map<string, Set<string>>();
      for (const ca of contextArguments) {
        // Per-entity nearest provider (not the Fetch's representative parentDepth)
        // so coalesced paths at different depths still get the right ancestor.
        const ancestor = resolveContextAncestor(entity, ancestors, ca, ctx.schema);
        // Re-bind bridge ResponseKey using this path's actual provider depth —
        // ca.parentDepth is from flattenPaths[0] and is wrong for mixed-depth
        // siblings (users.wrapper.transactions must not scan Wrapper selections).
        const providerDepth =
          ancestor === undefined
            ? ca.parentDepth
            : contextProviderParentDepth(entity, ancestors, ancestor);
        const occKey = providerOccurrenceAllocKey(path, providerDepth);
        let allocatedBridgeKeys = allocatedBridgeKeysByProvider.get(occKey);
        if (!allocatedBridgeKeys) {
          allocatedBridgeKeys = new Set();
          allocatedBridgeKeysByProvider.set(occKey, allocatedBridgeKeys);
        }
        const selectionPath = bindContextSelectionPathForFlattenPath(
          ca.selectionPath,
          path,
          providerDepth,
          ctx.operation,
          ctx.fragments,
          allocatedBridgeKeys,
        );
        const value =
          ancestor === undefined
            ? null
            : (readContextValue(ancestor, selectionPath, ctx.schema) ?? null);
        contextVars[ca.variableName] = value;
      }
      // Include field/arg names so currency=USD and locale=USD do not collide.
      const groupKey = stableStringifyContext(
        contextArguments.map(ca => ({
          field: ca.fieldName,
          arg: ca.argName,
          value: contextVars[ca.variableName],
        })),
      );
      const priorKey = seenContextByEntity.get(entity);
      if (priorKey !== undefined && priorKey !== groupKey) {
        // Same object at two response paths with different contexts: fork so
        // contextual writes cannot leak across positions.
        entity = forkEntityAtGatewayPath(ctx.data, gatewayPath, entity, ctx);
        ancestors = ancestors.slice();
      }
      seenContextByEntity.set(entity, groupKey);
      // Reuse only when a prior hop stored this representation under the same
      // context identity (rep-only keys must not satisfy contextual fields).
      if (
        tryReuseEntityIntoParent(ctx, hopSubschema, typeName, entity, node.selectionSet, groupKey)
      ) {
        continue;
      }
      located.push({
        entity,
        ancestors,
        gatewayPath,
        groupKey,
        contextVars,
      });
    }
  }
  if (!located.length) {
    // All matched entities were context-aware reused. Return a completed
    // result (not undefined): executeFetchNode returns this path directly
    // (`return tryExecuteEntitiesBatchWithContext(...)`) and never falls
    // through to representation-only batching.
    if (matchedEntityCount > 0) {
      return Promise.resolve();
    }
    return undefined;
  }

  const groups = new Map<string, ContextLocatedEntity[]>();
  for (const item of located) {
    let list = groups.get(item.groupKey);
    if (!list) {
      list = [];
      groups.set(item.groupKey, list);
    }
    list.push(item);
  }

  const selectionWithArgs = applyContextArgsToSelectionSet(
    node.selectionSet,
    contextArguments,
    typeName,
  );
  const schema = (hopSubschema.transformedSchema ?? hopSubschema.schema) as GraphQLSchema;
  const argName = inferMergeArgName(entry.argsFromKeys);
  if (argName == null) {
    return undefined;
  }
  // Client + context vars — merge/group allocators must avoid all of them.
  const reservedVariableNames = new Set(
    (ctx.operation.variableDefinitions ?? []).map(d => d.variable.name.value),
  );
  for (const ca of contextArguments) {
    reservedVariableNames.add(ca.variableName);
  }
  const mergeVar = mergeVariableName(argName, reservedVariableNames);
  const built = buildBatchedMergeDocument(
    schema,
    entry,
    [{ entityTypeName: typeName, selectionSet: selectionWithArgs }],
    ctx.operation.name,
    {
      ...ctx.operation,
      variableDefinitions: [
        ...(ctx.operation.variableDefinitions ?? []),
        ...contextArguments.map((ca): VariableDefinitionNode => ({
          kind: Kind.VARIABLE_DEFINITION,
          variable: {
            kind: Kind.VARIABLE,
            name: { kind: Kind.NAME, value: ca.variableName },
          },
          type: parseTypeString(ca.type),
        })),
      ],
    },
  );
  if (!built) {
    return undefined;
  }
  const resolvedMergeVar = built.mergeVariableName || mergeVar;
  let document = addContextVariableDefinitions(built.document, contextArguments);
  document = addClientVariableDefinitions(document, selectionWithArgs, ctx);
  const executor = getSubschemaExecutor(hopSubschema);

  const prepared: ContextGroupPrep[] = [];
  for (const group of groups.values()) {
    const keys: any[] = [];
    const parentKeyIndex: number[] = new Array(group.length);
    const identityToIndex = new Map<string, number>();
    const cacheKeyFn = entry.dataLoaderOptions?.cacheKeyFn;
    for (let i = 0; i < group.length; i++) {
      const key = entry.key(group[i]!.entity);
      if (key == null) {
        parentKeyIndex[i] = -1;
        continue;
      }
      const identity = cacheKeyFn != null ? String(cacheKeyFn(key)) : JSON.stringify(key);
      let idx = identityToIndex.get(identity);
      if (idx == null) {
        idx = keys.length;
        identityToIndex.set(identity, idx);
        keys.push(key);
      }
      parentKeyIndex[i] = idx;
    }
    if (!keys.length) {
      continue;
    }
    prepared.push({
      items: group,
      keys,
      parentKeyIndex,
      contextVars: group[0]!.contextVars,
    });
  }
  if (!prepared.length) {
    return undefined;
  }

  const mergeField = schema.getQueryType()?.getFields()[entry.fieldName];
  const mergeReturnsList = mergeField != null && isListType(getNullableType(mergeField.type));

  // Singleton merge fields (e.g. `localeById(id: ID!): Locale`) cannot batch
  // multiple keys in one argsFromKeys call that only forwards ids[0].
  // Bucket parents by key index in one pass (O(items), not O(keys×items)).
  if (!mergeReturnsList) {
    const expanded: ContextGroupPrep[] = [];
    for (const prep of prepared) {
      const buckets: Array<{
        items: ContextLocatedEntity[];
        parentKeyIndex: number[];
      } | null> = new Array(prep.keys.length).fill(null);
      for (let i = 0; i < prep.items.length; i++) {
        const ki = prep.parentKeyIndex[i]!;
        if (ki < 0 || ki >= prep.keys.length) {
          continue;
        }
        let bucket = buckets[ki];
        if (!bucket) {
          bucket = { items: [], parentKeyIndex: [] };
          buckets[ki] = bucket;
        }
        bucket.items.push(prep.items[i]!);
        bucket.parentKeyIndex.push(0);
      }
      for (let ki = 0; ki < prep.keys.length; ki++) {
        const bucket = buckets[ki];
        if (!bucket?.items.length) {
          continue;
        }
        expanded.push({
          items: bucket.items,
          keys: [prep.keys[ki]!],
          parentKeyIndex: bucket.parentKeyIndex,
          contextVars: prep.contextVars,
        });
      }
    }
    prepared.length = 0;
    prepared.push(...expanded);
    if (!prepared.length) {
      return undefined;
    }
  }

  // Alias nullable context groups into one request (gateway `_entities_N` parity).
  // Singleton (non-list) merge fields cannot concatenate aliased list payloads.
  // Non-null merge roots still alias: Federation `_entities: [_Entity]!` is
  // non-null by spec and Apollo Gateway aliases the same way; entity-level
  // failures map into list indices rather than nulling sibling aliases.
  const canAlias =
    mergeReturnsList &&
    prepared.length > 1 &&
    contextArguments.every(ca => !ca.type.trim().endsWith('!'));

  const mergeGroupResult = (prep: ContextGroupPrep, payload: unknown) => {
    let entities = payload;
    if (entry.valuesFromResults != null && entities != null) {
      entities = entry.valuesFromResults(entities, prep.keys);
    }
    if (!Array.isArray(entities)) {
      if (entities instanceof Error) {
        for (const item of prep.items) {
          pushContextEntityError(ctx, entities, item, node.selectionSet);
        }
        return;
      }
      // Singleton merge field: one object result for the single key.
      if (
        !mergeReturnsList &&
        entities != null &&
        typeof entities === 'object' &&
        prep.keys.length === 1
      ) {
        entities = [entities];
      } else {
        return;
      }
    }
    for (let i = 0; i < prep.items.length; i++) {
      const ki = prep.parentKeyIndex[i]!;
      if (ki < 0) {
        continue;
      }
      const entityResult = entities[ki];
      if (entityResult instanceof Error) {
        pushContextEntityError(ctx, entityResult, prep.items[i]!, node.selectionSet);
        continue;
      }
      if (entityResult == null || typeof entityResult !== 'object') {
        continue;
      }
      // Do not pass ctx: contextual results must not propagate into forks of
      // other context groups. Ordinary merges still pass ctx so late ordinary
      // fields reach registered forks.
      mergeEntityIntoParent(
        prep.items[i]!.entity,
        entityResult as Record<string, any>,
        ctx.schema,
        node.subschema,
      );
      rememberEntityForReuse(
        ctx,
        node.subschema,
        typeName,
        prep.items[i]!.entity,
        prep.items[i]!.groupKey,
      );
    }
  };

  const recordGroupRejection = (prep: ContextGroupPrep, err: unknown) => {
    const error = normalizeExecutorRejection(err);
    for (let i = 0; i < prep.items.length; i++) {
      // Parents whose keys were never submitted (parentKeyIndex -1) must not
      // receive rejection fanout — matches the response-error path.
      if (prep.parentKeyIndex[i]! < 0) {
        continue;
      }
      pushContextEntityError(ctx, error, prep.items[i]!, node.selectionSet);
    }
    return null;
  };

  if (canAlias) {
    const groupVariableNames = [resolvedMergeVar, ...contextArguments.map(ca => ca.variableName)];
    const aliased = writeContextAliasedDocument(document, groupVariableNames, prepared.length);
    if (aliased) {
      const variables: Record<string, unknown> = {
        ...pickClientVariables(document, ctx),
      };
      prepared.forEach((prep, groupIndex) => {
        const groupVars: Record<string, unknown> = {
          ...remapMergeArgsToVariables(entry.argsFromKeys(prep.keys), reservedVariableNames),
          ...prep.contextVars,
        };
        Object.assign(
          variables,
          renameGroupVariables(
            groupVars,
            aliased.groupedVariables,
            groupIndex,
            aliased.reservedVarNames,
          ),
        );
      });
      return handleMaybePromise(
        () =>
          executor({
            document: aliased.document,
            variables,
            context: ctx.contextValue,
            rootValue: hopSubschema.rootValue ?? ctx.rootValue,
            operationType: OperationTypeNode.QUERY,
            signal: ctx.signal,
            subgraphName: hopSubschema.name,
          } satisfies ExecutionRequest) as MaybePromise<ExecutionResult>,
        (result: ExecutionResult) => {
          const counts = prepared.map(p => p.keys.length);
          const unaliased = unaliasContextResult(
            result,
            aliased.responseKeys,
            aliased.responseKeys.map(() => counts),
          );
          if (unaliased.errors?.length) {
            pushMappedContextBatchErrors(
              ctx,
              unaliased.errors,
              prepared,
              true,
              mergeReturnsList,
              node.selectionSet,
            );
          }
          // When valuesFromResults is present, pass each group's full aliased
          // payload before key-count trimming so the callback can map extras
          // (e.g. `[extra, a]` for key `[a]`) onto keys. Without a callback,
          // keep the positional slice of the unaliased concatenation.
          if (entry.valuesFromResults != null && result.data && typeof result.data === 'object') {
            const mergeFieldKey = aliased.responseKeys[0] ?? entry.fieldName;
            for (let groupIndex = 0; groupIndex < prepared.length; groupIndex++) {
              const aliasName = `${mergeFieldKey}_${groupIndex}`;
              mergeGroupResult(
                prepared[groupIndex]!,
                (result.data as Record<string, unknown>)[aliasName],
              );
            }
            return null;
          }
          const payload = unaliased.data?.[entry.fieldName];
          if (!Array.isArray(payload)) {
            return null;
          }
          let offset = 0;
          for (const prep of prepared) {
            mergeGroupResult(prep, payload.slice(offset, offset + prep.keys.length));
            offset += prep.keys.length;
          }
          return null;
        },
        (err: unknown) => {
          for (const prep of prepared) {
            recordGroupRejection(prep, err);
          }
          return null;
        },
      );
    }
  }

  const jobs: MaybePromise<unknown>[] = [];
  for (const prep of prepared) {
    const variables: Record<string, unknown> = {
      ...pickClientVariables(document, ctx),
      ...remapMergeArgsToVariables(entry.argsFromKeys(prep.keys), reservedVariableNames),
      ...prep.contextVars,
    };
    jobs.push(
      handleMaybePromise(
        () =>
          executor({
            document,
            variables,
            context: ctx.contextValue,
            rootValue: hopSubschema.rootValue ?? ctx.rootValue,
            operationType: OperationTypeNode.QUERY,
            signal: ctx.signal,
            subgraphName: hopSubschema.name,
          } satisfies ExecutionRequest) as MaybePromise<ExecutionResult>,
        (result: ExecutionResult) => {
          if (result.errors?.length) {
            pushMappedContextBatchErrors(
              ctx,
              result.errors,
              [prep],
              false,
              mergeReturnsList,
              node.selectionSet,
            );
          }
          mergeGroupResult(prep, result.data?.[entry.fieldName]);
        },
        (err: unknown) => recordGroupRejection(prep, err),
      ),
    );
  }
  // Return null (not undefined) on sync completion so the caller does not
  // fall through to the non-context batch path.
  return handleMaybePromise(
    () => awaitMaybePromises(jobs),
    () => null,
  );
}

function filterVariableDefinitions(
  defs: readonly VariableDefinitionNode[] | undefined,
  used: Set<string>,
): VariableDefinitionNode[] | undefined {
  if (!defs?.length) {
    return undefined;
  }
  const filtered = defs.filter(d => used.has(d.variable.name.value));
  return filtered.length ? filtered : undefined;
}

/**
 * When sibling inline fragments select the same field with conflicting
 * nullability (User.id: ID! vs Admin.id: ID), rewrite with `_nullable_` /
 * `_nonNullable_` aliases - same as finalizeGatewayRequest.
 */

function addClientVariableDefinitions(
  document: DocumentNode,
  selectionSet: SelectionSetNode,
  ctx: BackboneExecutionContext,
): DocumentNode {
  const used = new Set<string>();
  visit(
    { kind: Kind.FIELD, name: { kind: Kind.NAME, value: '_' }, selectionSet },
    {
      Variable(v) {
        used.add(v.name.value);
      },
    },
  );
  const clientDefs = filterVariableDefinitions(ctx.operation.variableDefinitions, used);
  if (!clientDefs?.length) {
    return document;
  }
  const op = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION);
  if (!op || op.kind !== Kind.OPERATION_DEFINITION) {
    return document;
  }
  const existing = new Set((op.variableDefinitions ?? []).map(v => v.variable.name.value));
  const extra = clientDefs.filter(d => !existing.has(d.variable.name.value));
  if (!extra.length) {
    return document;
  }
  return {
    kind: Kind.DOCUMENT,
    definitions: document.definitions.map(def => {
      if (def.kind !== Kind.OPERATION_DEFINITION) {
        return def;
      }
      return {
        ...def,
        variableDefinitions: [...(def.variableDefinitions ?? []), ...extra],
      };
    }),
  };
}

function pickClientVariables(
  document: DocumentNode,
  ctx: BackboneExecutionContext,
): Record<string, unknown> {
  const op = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION);
  const out: Record<string, unknown> = {};
  if (!op || op.kind !== Kind.OPERATION_DEFINITION) {
    return out;
  }
  const wire = ctx.wireVariableValues;
  for (const def of op.variableDefinitions ?? []) {
    const name = def.variable.name.value;
    // Same raw-hop rules: only forward client-supplied names; prefer wire
    // form (enum names) over coerced internals; keep explicit nulls.
    if (!shouldForwardRawHopVariable(ctx, name)) {
      continue;
    }
    if (
      Object.prototype.hasOwnProperty.call(ctx.variableValues, name) &&
      ctx.variableValues[name] !== undefined
    ) {
      out[name] =
        wire != null && Object.prototype.hasOwnProperty.call(wire, name) && wire[name] !== undefined
          ? wire[name]
          : ctx.variableValues[name];
    }
  }
  return out;
}

interface ContextAliasedDocument {
  document: DocumentNode;
  responseKeys: string[];
  groupedVariables: Set<string>;
  /** Names that must not be used as group-suffixed vars (client + op vars). */
  reservedVarNames: ReadonlySet<string>;
}

/**
 * Write the merge operation out once per context group with `_entities_N`
 * aliases and per-group copies of grouped variables (representations / context vars).
 */

function writeContextAliasedDocument(
  document: DocumentNode,
  groupVariables: string[],
  groups: number,
): ContextAliasedDocument | null {
  let operation:
    Extract<(typeof document.definitions)[number], { kind: Kind.OPERATION_DEFINITION }> | undefined;
  const fragments: FragmentDefinitionNode[] = [];
  for (const definition of document.definitions) {
    if (definition.kind === Kind.OPERATION_DEFINITION && !operation) {
      operation = definition;
    } else if (definition.kind === Kind.FRAGMENT_DEFINITION) {
      fragments.push(definition);
    } else if (definition.kind !== Kind.OPERATION_DEFINITION) {
      return null;
    }
  }
  if (!operation || operation.directives?.length) {
    return null;
  }

  const groupedVariables = new Set<string>();
  const sharedDefinitions: VariableDefinitionNode[] = [];
  const groupedDefinitions: VariableDefinitionNode[] = [];
  for (const definition of operation.variableDefinitions ?? []) {
    const name = definition.variable.name.value;
    if (groupVariables.includes(name)) {
      groupedVariables.add(name);
      groupedDefinitions.push(definition);
    } else {
      sharedDefinitions.push(definition);
    }
  }
  if (!groupedDefinitions.length) {
    return null;
  }

  const fields: FieldNode[] = [];
  for (const selection of operation.selectionSet.selections) {
    if (selection.kind !== Kind.FIELD) {
      return null;
    }
    fields.push(selection);
  }
  const responseKeys = fields.map(field => field.alias?.value ?? field.name.value);
  const fragmentNames = new Set(fragments.map(fragment => fragment.name.value));
  // Client / pre-existing vars in this operation — avoid `${base}_${group}` clashes.
  const reservedVarNames = new Set(
    (operation.variableDefinitions ?? []).map(d => d.variable.name.value),
  );

  const variableDefinitions = [...sharedDefinitions];
  const selections: FieldNode[] = [];
  const groupFragments: FragmentDefinitionNode[] = [];
  for (let group = 0; group < groups; group++) {
    const fieldSuffix = (name: string) => `${name}_${group}`;
    const varSuffix = (name: string) => aliasedGroupVarName(name, group, reservedVarNames);
    const rename = <T extends ASTNode>(node: T): T =>
      visit(node, {
        Variable: variable =>
          groupedVariables.has(variable.name.value)
            ? {
                ...variable,
                name: { ...variable.name, value: varSuffix(variable.name.value) },
              }
            : undefined,
        FragmentSpread: spread =>
          fragmentNames.has(spread.name.value)
            ? {
                ...spread,
                name: { ...spread.name, value: fieldSuffix(spread.name.value) },
              }
            : undefined,
      });
    variableDefinitions.push(...groupedDefinitions.map(rename));
    fields.forEach((field, i) => {
      selections.push(
        rename({
          ...field,
          alias: { kind: Kind.NAME, value: fieldSuffix(responseKeys[i]!) },
        }),
      );
    });
    groupFragments.push(
      ...fragments.map(fragment =>
        rename({
          ...fragment,
          name: { ...fragment.name, value: fieldSuffix(fragment.name.value) },
        }),
      ),
    );
  }

  return {
    document: {
      ...document,
      definitions: [
        {
          ...operation,
          variableDefinitions,
          selectionSet: { ...operation.selectionSet, selections },
        },
        ...groupFragments,
      ],
    },
    responseKeys,
    groupedVariables,
    reservedVarNames,
  };
}

/**
 * Group-suffixed variable name that avoids every reserved client/generated
 * name, including the `__mesh_` fallback itself. Pure so document rewrite and
 * variable remap stay aligned.
 */

function aliasedGroupVarName(base: string, group: number, reserved: ReadonlySet<string>): string {
  let n = 0;
  while (true) {
    const candidate =
      n === 0
        ? `${base}_${group}`
        : n === 1
          ? `__mesh_${base}_${group}`
          : `__mesh_${base}_${group}_${n - 1}`;
    n++;
    if (!reserved.has(candidate)) {
      return candidate;
    }
  }
}

function splitGroup(name: string): [string, number] | null {
  const match = /^(.+)_(\d+)$/.exec(name);
  return match ? [match[1]!, Number(match[2])] : null;
}

function renameGroupVariables(
  variables: Record<string, unknown>,
  groupedVariables: Set<string>,
  group: number,
  reservedVarNames: ReadonlySet<string> = new Set(),
): Record<string, unknown> {
  const renamed: Record<string, unknown> = Object.create(null);
  for (const [name, value] of Object.entries(variables)) {
    renamed[
      groupedVariables.has(name) ? aliasedGroupVarName(name, group, reservedVarNames) : name
    ] = value;
  }
  return renamed;
}

/**
 * Map a subgraph entity Error onto each affected gateway response path.
 * Deduplicated representations emit one relocated error per parent position.
 * Pathless failures expand onto each selected leaf response key (including
 * aliases) so clients can identify which contextual fields failed.
 */

function pushContextEntityError(
  ctx: BackboneExecutionContext,
  entityResult: Error,
  item: ContextLocatedEntity,
  selectionSet?: SelectionSetNode,
): void {
  const runtimeTypeName =
    typeof item.entity?.__typename === 'string' ? item.entity.__typename : undefined;
  const leaves = selectionSet
    ? leafResponseKeysFromSelection(selectionSet, ctx.schema, runtimeTypeName)
    : [];
  const expandOntoLeaves = (error: GraphQLError) => {
    if (leaves.length) {
      for (const leaf of leaves) {
        ctx.errors.push(relocatedError(error, [...item.gatewayPath, leaf]));
      }
      return;
    }
    ctx.errors.push(relocatedError(error, [...item.gatewayPath]));
  };

  if (isGraphQLErrorLike(entityResult)) {
    const rest =
      entityResult.path?.length && typeof entityResult.path[1] === 'number'
        ? entityResult.path.slice(2)
        : (entityResult.path?.slice(1) ?? []);
    if (rest.length) {
      // Preserve subgraph child suffix (field / nested path).
      ctx.errors.push(relocatedError(entityResult, [...item.gatewayPath, ...rest]));
      return;
    }
    expandOntoLeaves(entityResult);
    return;
  }
  // Pathless executor rejections (e.g. `new Error('connection reset')`).
  expandOntoLeaves(new GraphQLError(entityResult.message, { originalError: entityResult }));
}

/**
 * Map `_entities[i].…` (or aliased merge-field) errors onto public response
 * paths via each group's entity→parent mapping. When `concatenated`, path[1]
 * indexes the joined payload across prepared groups.
 *
 * Singleton merge fields (`localeById(id:): Locale`) return errors as
 * `["localeById", …suffix]` with no numeric index — remap onto every parent
 * for that single key, preserving the suffix. Identification uses the known
 * merge return shape (`mergeReturnsList`), not key counts alone.
 */

function pushMappedContextBatchErrors(
  ctx: BackboneExecutionContext,
  errors: readonly GraphQLError[],
  prepared: ContextGroupPrep[],
  concatenated: boolean,
  mergeReturnsList: boolean,
  selectionSet?: SelectionSetNode,
): void {
  const relocateToParents = (
    error: GraphQLError,
    items: ContextLocatedEntity[],
    suffix: ReadonlyArray<string | number>,
  ) => {
    for (const item of items) {
      if (suffix.length) {
        ctx.errors.push(relocatedError(error, [...item.gatewayPath, ...suffix]));
        continue;
      }
      // Pathless / merge-root-only: expand onto each selected leaf response key
      // (including aliases) so clients can identify the failed field. Filter
      // typed fragments by this parent's runtime type so a covering Book/Movie
      // Fetch does not report Book-only leaves on a Movie parent.
      const runtimeTypeName =
        typeof item.entity?.__typename === 'string' ? item.entity.__typename : undefined;
      const leaves = selectionSet
        ? leafResponseKeysFromSelection(selectionSet, ctx.schema, runtimeTypeName)
        : [];
      if (leaves.length) {
        for (const leaf of leaves) {
          ctx.errors.push(relocatedError(error, [...item.gatewayPath, leaf]));
        }
      } else {
        ctx.errors.push(relocatedError(error, [...item.gatewayPath]));
      }
    }
  };

  for (const error of errors) {
    const path = error.path;
    if (!path?.length) {
      // Truly pathless GraphQL errors — expand onto submitted parents' leaves.
      const submitted: ContextLocatedEntity[] = [];
      for (const prep of prepared) {
        for (let i = 0; i < prep.items.length; i++) {
          if (prep.parentKeyIndex[i]! < 0) {
            continue;
          }
          submitted.push(prep.items[i]!);
        }
      }
      if (submitted.length) {
        relocateToParents(error, submitted, []);
      } else {
        ctx.errors.push(error);
      }
      continue;
    }
    // No list index at path[1]: singleton child path, or list-root failure.
    if (typeof path[1] !== 'number') {
      if (!mergeReturnsList) {
        // Singleton: ["localeById", "label"] → every parent for the single key.
        let mappedSingleton = false;
        for (const prep of prepared) {
          if (!prep.items.length) {
            continue;
          }
          relocateToParents(error, prep.items, path.slice(1));
          mappedSingleton = true;
        }
        if (!mappedSingleton) {
          ctx.errors.push(error);
        }
        continue;
      }
      // List merge root failure: only parents whose keys were submitted.
      const submitted: ContextLocatedEntity[] = [];
      for (const prep of prepared) {
        for (let i = 0; i < prep.items.length; i++) {
          if (prep.parentKeyIndex[i]! < 0) {
            continue;
          }
          submitted.push(prep.items[i]!);
        }
      }
      if (submitted.length) {
        relocateToParents(error, submitted, path.slice(1));
      } else {
        ctx.errors.push(error);
      }
      continue;
    }
    const keyIndex = path[1];
    let offset = 0;
    let mapped = false;
    for (const prep of prepared) {
      const end = offset + prep.keys.length;
      const inGroup = concatenated
        ? keyIndex >= offset && keyIndex < end
        : keyIndex >= 0 && keyIndex < prep.keys.length;
      if (!inGroup) {
        if (concatenated) {
          offset = end;
        }
        continue;
      }
      const localIndex = concatenated ? keyIndex - offset : keyIndex;
      const matched: ContextLocatedEntity[] = [];
      for (let i = 0; i < prep.items.length; i++) {
        if (prep.parentKeyIndex[i] !== localIndex) {
          continue;
        }
        matched.push(prep.items[i]!);
      }
      if (matched.length) {
        relocateToParents(error, matched, path.slice(2));
        mapped = true;
      }
      break;
    }
    if (!mapped) {
      ctx.errors.push(error);
    }
  }
}

function unaliasContextResult(
  result: ExecutionResult,
  responseKeys: string[],
  counts: number[][],
): ExecutionResult {
  const groups = counts[0]?.length ?? 0;
  const offsets = counts.map(keyCounts => {
    const keyOffsets = [0];
    for (const count of keyCounts) {
      keyOffsets.push(keyOffsets[keyOffsets.length - 1]! + count);
    }
    return keyOffsets;
  });
  const parseResponseKey = (alias: unknown) => {
    const split = typeof alias === 'string' ? splitGroup(alias) : null;
    const key = split ? responseKeys.indexOf(split[0]) : -1;
    return split && key !== -1 && split[1] < groups ? { key, group: split[1] } : null;
  };

  let data = result.data;
  if (data && typeof data === 'object') {
    const merged = offsets.map(keyOffsets => new Array(keyOffsets[groups]).fill(null));
    for (const [alias, value] of Object.entries(data)) {
      const parsed = parseResponseKey(alias);
      if (!parsed || !Array.isArray(value)) {
        continue;
      }
      const start = offsets[parsed.key]![parsed.group]!;
      const end = offsets[parsed.key]![parsed.group + 1]!;
      for (let i = 0; i < value.length && start + i < end; i++) {
        merged[parsed.key]![start + i] = value[i];
      }
    }
    data = Object.fromEntries(responseKeys.map((key, index) => [key, merged[index]]));
  }

  const errors = result.errors?.flatMap(error => {
    const parsed = parseResponseKey(error.path?.[0]);
    if (!parsed) {
      return [error];
    }
    const key = responseKeys[parsed.key]!;
    const start = offsets[parsed.key]![parsed.group]!;
    const end = offsets[parsed.key]![parsed.group + 1]!;
    const index = error.path![1];
    if (index === undefined) {
      if (start === end) {
        return [relocatedError(error, undefined)];
      }
      return Array.from({ length: end - start }, (_, i) => relocatedError(error, [key, start + i]));
    }
    if (typeof index !== 'number') {
      return [relocatedError(error, [key, ...error.path!.slice(1)])];
    }
    if (start + index >= end) {
      return [relocatedError(error, undefined)];
    }
    return [relocatedError(error, [key, start + index, ...error.path!.slice(2)])];
  });

  return { ...result, data, errors };
}

function applyContextArgsToSelectionSet(
  selectionSet: SelectionSetNode,
  contextArguments: StitchContextArgument[],
  enclosingType?: string,
): SelectionSetNode {
  return {
    kind: Kind.SELECTION_SET,
    selections: selectionSet.selections.map(sel => {
      if (sel.kind === Kind.INLINE_FRAGMENT) {
        const on = sel.typeCondition?.name.value ?? enclosingType;
        return {
          ...sel,
          selectionSet: applyContextArgsToSelectionSet(sel.selectionSet, contextArguments, on),
        };
      }
      if (sel.kind !== Kind.FIELD) {
        return sel;
      }
      // One rewrite per fieldName+argName within this typed branch; aliases share.
      const fieldArgs: StitchContextArgument[] = [];
      for (const ca of contextArguments) {
        if (ca.fieldName !== sel.name.value) {
          continue;
        }
        if (
          ca.typeCondition != null &&
          enclosingType != null &&
          ca.typeCondition !== enclosingType
        ) {
          continue;
        }
        if (fieldArgs.some(existing => existing.argName === ca.argName)) {
          continue;
        }
        fieldArgs.push(ca);
      }
      if (!fieldArgs.length) {
        return sel;
      }
      const existingArgNames = new Set((sel.arguments ?? []).map(a => a.name.value));
      const extraArgs: ArgumentNode[] = [];
      for (const ca of fieldArgs) {
        if (existingArgNames.has(ca.argName)) {
          continue;
        }
        existingArgNames.add(ca.argName);
        extraArgs.push({
          kind: Kind.ARGUMENT,
          name: { kind: Kind.NAME, value: ca.argName },
          value: {
            kind: Kind.VARIABLE,
            name: { kind: Kind.NAME, value: ca.variableName },
          },
        });
      }
      if (!extraArgs.length) {
        return sel;
      }
      return {
        ...sel,
        arguments: [...(sel.arguments ?? []), ...extraArgs],
      };
    }),
  };
}

function addContextVariableDefinitions(
  document: DocumentNode,
  contextArguments: StitchContextArgument[],
): DocumentNode {
  const op = document.definitions.find(d => d.kind === Kind.OPERATION_DEFINITION);
  if (!op || op.kind !== Kind.OPERATION_DEFINITION) {
    return document;
  }
  // Only define variables referenced in the document (aliased fields share one
  // rewrite; unused `$__context_N` would fail subgraph validation).
  const used = new Set<string>();
  visit(document, {
    Variable(v) {
      used.add(v.name.value);
    },
  });
  const existing = new Set((op.variableDefinitions ?? []).map(v => v.variable.name.value));
  const extra: VariableDefinitionNode[] = contextArguments
    .filter(ca => used.has(ca.variableName) && !existing.has(ca.variableName))
    .map((ca): VariableDefinitionNode => ({
      kind: Kind.VARIABLE_DEFINITION,
      variable: {
        kind: Kind.VARIABLE,
        name: { kind: Kind.NAME, value: ca.variableName },
      },
      type: parseTypeString(ca.type),
    }));
  if (!extra.length) {
    return document;
  }
  return {
    kind: Kind.DOCUMENT,
    definitions: document.definitions.map(def => {
      if (def.kind !== Kind.OPERATION_DEFINITION) {
        return def;
      }
      return {
        ...def,
        variableDefinitions: [...(def.variableDefinitions ?? []), ...extra],
      };
    }),
  };
}

function parseTypeString(typeStr: string): TypeNode {
  // Nullable named types are the common case for contextual args (composition
  // requires nullable). Non-null / list forms are rare but supported via parseType.
  return parseType(typeStr);
}

/**
 * Parse `@resolveTo(result:)` into path segments (`items[0]` / `items.0` →
 * `['items','0']`), matching plan-time wrapSelectionUnderResultPath.
 */
function parseResolveToResultSegments(resultPath: string | undefined): string[] {
  if (resultPath == null || resultPath === '') {
    return [];
  }
  const out: string[] = [];
  for (const chunk of resultPath.split('.')) {
    if (!chunk.length) {
      continue;
    }
    const re = /([^[\]]+)|\[(\d+)\]/g;
    let m: RegExpExecArray | null;
    while ((m = re.exec(chunk))) {
      out.push(m[1] ?? m[2]!);
    }
  }
  return out;
}

/**
 * Walk `@resolveTo(result:)` into a subgraph payload. List roots map the full
 * expression over each element (classic `generateValuesFromResults`); numeric
 * segments still index into arrays.
 */
function extractResolveToResult(value: any, resultPath: string | undefined): any {
  const segments = parseResolveToResultSegments(resultPath);
  if (!segments.length) {
    return value;
  }
  return extractResolveToResultSegments(value, segments);
}

function extractResolveToResultSegments(value: any, segments: string[]): any {
  if (!segments.length) {
    return value === undefined ? null : value;
  }
  if (value == null) {
    return null;
  }
  const [head, ...rest] = segments;
  const isIndex = /^\d+$/.test(head!);
  // List projection: map the remaining expression over each element unless the
  // next segment is an explicit numeric index into this array.
  if (Array.isArray(value) && !isIndex) {
    return value.map(item => extractResolveToResultSegments(item, segments));
  }
  if (value instanceof Error || isGraphQLErrorLike(value)) {
    return value;
  }
  if (typeof value !== 'object') {
    return null;
  }
  return extractResolveToResultSegments(value[head!], rest);
}

/**
 * Coerce a wire leaf extracted via `resultPath` (delegation parsed the wrapper
 * object only) into gateway-internal form before LOCAL_ROOT_LEAF marking.
 */
function coerceProjectedResolveToLeaf(value: any, returnType: GraphQLOutputType | undefined): any {
  if (value == null || returnType == null) {
    return value;
  }
  let current: GraphQLOutputType = returnType;
  while (isNonNullType(current)) {
    current = current.ofType;
  }
  // `resultPath` can project a list of leaves (`[Status]` / `["READY"]`).
  // parseValue is per-item — recurse list wrappers before coercing named leaves.
  if (isListType(current)) {
    if (!Array.isArray(value)) {
      return value;
    }
    return value.map(item => coerceProjectedResolveToLeaf(item, current.ofType));
  }
  const named = getNamedType(current);
  if (!isLeafType(named)) {
    return value;
  }
  try {
    return named.parseValue(value);
  } catch {
    return value;
  }
}

/**
 * Prepare an extracted resolveToWrite value: annotate composites for later
 * entity hops. Leaves from `delegateToSchema` are already gateway-internal
 * (delegation completed parseValue); do not parse again.
 */
function prepareResolveToWriteValue(
  value: any,
  returnType: GraphQLOutputType | undefined,
  subschema: Subschema,
  _schema?: GraphQLSchema,
): any {
  if (value == null || returnType == null) {
    if (value != null && typeof value === 'object') {
      return annotateValue(value, [], subschema);
    }
    return value;
  }
  if (isNonNullType(returnType)) {
    return prepareResolveToWriteValue(value, returnType.ofType, subschema, _schema);
  }
  if (isListType(returnType)) {
    if (!Array.isArray(value)) {
      return prepareResolveToWriteValue(value, returnType.ofType, subschema, _schema);
    }
    return value.map(item =>
      prepareResolveToWriteValue(item, returnType.ofType, subschema, _schema),
    );
  }
  if (isLeafType(getNamedType(returnType))) {
    return value;
  }
  const annotated = annotateValue(value, [], subschema);
  stampConcreteTypename(annotated, returnType);
  return annotated;
}

function executeFetchNode(
  node: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  const executor = getSubschemaExecutor(node.subschema);

  // First-class `@resolveTo`: fetch a subgraph root field for each parent at
  // flattenPaths and write into parent[responseKey] (optional resultPath).
  if (node.resolveToWrite && node.rootField && node.flattenPaths?.length) {
    const {
      responseKey,
      argsFromParent,
      argsFromFieldArgs,
      sourceArgTemplates,
      clientFieldNode,
      resultPath,
      operation: sourceOperation,
    } = node.resolveToWrite;
    const sourceField = node.rootField;
    const declaringTypeName =
      node.parentTypeName ??
      (node.flattenPaths[0]?.length
        ? undefined
        : getDefinedRootType(ctx.schema, ctx.operation.operation)?.name);
    const declaringType = declaringTypeName ? ctx.schema.getType(declaringTypeName) : undefined;
    // One fetch per unique parent, but keep every gateway path so errors
    // surface under each response location (shared parent, multi flattenPaths).
    const parentsWithPaths: Array<{
      parent: Record<string, any>;
      gatewayPaths: Array<Array<string | number>>;
    }> = [];
    const byParent = new Map<Record<string, any>, number>();
    for (const path of node.flattenPaths) {
      for (const { entity: p, gatewayPath } of collectEntitiesAtPathWithPaths(ctx.data, path)) {
        if (p == null || typeof p !== 'object') {
          continue;
        }
        if (
          declaringType &&
          (isObjectType(declaringType) || isInterfaceType(declaringType)) &&
          !parentMatchesIslandType(p, declaringType, ctx.schema)
        ) {
          continue;
        }
        // Concrete type with its own @resolveTo source must not also receive an
        // abstract hop's different source — but only when a concrete hop for the
        // same responseKey is actually in the plan (Book-only-under-Node must
        // still get nodeAuthor).
        if (
          declaringType &&
          isInterfaceType(declaringType) &&
          clientFieldHasDifferentResolveToSource(
            p,
            declaringType,
            ctx.schema,
            sourceField,
            clientFieldNode,
            node.subschema,
            node.resolveToWrite?.operation,
          ) &&
          planHasActiveConcreteResolveToWrite(ctx, p.__typename, responseKey, path)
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
    const templatesNeedFieldArgs =
      !!sourceArgTemplates &&
      Object.values(sourceArgTemplates).some(expr =>
        getInterpolationKeys(expr).some(
          key =>
            key === 'args' ||
            key.startsWith('args.') ||
            key.startsWith('args[') ||
            key.startsWith('args#'),
        ),
      );
    let fieldArgs: Record<string, any> = {};
    if (
      clientFieldNode &&
      ((argsFromFieldArgs && Object.keys(argsFromFieldArgs).length) || templatesNeedFieldArgs)
    ) {
      let gatewayField: { type: any; args?: any } | undefined;
      if (declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))) {
        gatewayField = declaringType.getFields()[clientFieldNode.name.value];
      }
      if (gatewayField) {
        // Match Island / transform-root: apply operation-variable defaults
        // before reading client field args for `{args.*}`.
        ensureUsedVariableValues(
          collectUsedVariableNames(clientFieldNode),
          ctx.variableValues,
          ctx.variableDefaults,
        );
        fieldArgs = getArgumentValues(
          gatewayField as any,
          clientFieldNode,
          asGetArgumentValuesVariables(ctx.variableValues),
        );
      }
    }
    const clientFieldName = clientFieldNode?.name.value ?? sourceField.name.value;
    /** Write value + resolved marker onto parent and any contextual forks. */
    const assignResolveToField = (parent: Record<string, any>, fieldValue: any) => {
      const apply = (obj: Record<string, any>) => {
        // Partially overlapping interface hops stay separate so OnlyA/OnlyB are
        // not skipped, but a Shared parent can match both. Merge composite
        // writes into the same responseKey (author { id } ∪ author { name })
        // instead of letting the later hop overwrite. Seeded parent properties
        // (Query.item returned tags) are not prior plan writes — replace those.
        // Null/error still replaces.
        if (
          fieldValue != null &&
          isPlanResolvedField(obj, responseKey) &&
          Object.prototype.hasOwnProperty.call(obj, responseKey) &&
          obj[responseKey] != null
        ) {
          obj[responseKey] = mergeRootValues(obj[responseKey], fieldValue);
        } else {
          obj[responseKey] = fieldValue;
        }
        markPlanResolvedField(obj, responseKey);
      };
      apply(parent);
      const forksMap = ctx.entityForks;
      if (!forksMap) {
        return;
      }
      const seenForks = new Set<Record<string, any>>([parent]);
      const queue = [...(forksMap.get(parent) ?? [])];
      while (queue.length) {
        const fork = queue.shift()!;
        if (seenForks.has(fork)) {
          continue;
        }
        seenForks.add(fork);
        apply(fork);
        const next = forksMap.get(fork);
        if (next?.length) {
          queue.push(...next);
        }
      }
    };
    let gatewayFieldType: GraphQLOutputType | undefined;
    if (declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))) {
      gatewayFieldType = declaringType.getFields()[clientFieldName]?.type;
    }
    const writeResolveTo = (
      parent: Record<string, any>,
      gatewayPaths: Array<Array<string | number>>,
      value: any,
    ) => {
      const pushFieldError = (raw: unknown) => {
        const gqlErr = errorFromFetchThrow(raw, node.subschema, responseKey, sourceField);
        const originalPath =
          (raw instanceof GraphQLError ? raw.path : undefined) ??
          (gqlErr instanceof GraphQLError ? gqlErr.path : undefined);
        for (const gatewayPath of gatewayPaths) {
          const fieldPath = [...gatewayPath, responseKey];
          let suffix = [...errorPathSuffixUnder(originalPath, fieldPath)];
          // After `resultPath` projection the GraphQLError.path is still
          // source-relative (`items.0.profile.name`). Strip consumed projection
          // segments from the suffix (or recover them from the original path)
          // so we never report `book.projected.items.0.profile.name`.
          if (resultPath && originalPath?.length) {
            const resultSegs = parseResolveToResultSegments(resultPath);
            if (
              resultSegs.length &&
              suffix.length >= resultSegs.length &&
              resultSegs.every((seg, i) => String(suffix[i]) === seg)
            ) {
              suffix = suffix.slice(resultSegs.length);
            } else if (!suffix.length) {
              for (let start = 0; start <= originalPath.length - resultSegs.length; start++) {
                if (resultSegs.every((seg, i) => String(originalPath[start + i]) === seg)) {
                  suffix = originalPath.slice(start + resultSegs.length).map(s => s);
                  break;
                }
              }
            }
          }
          ctx.errors.push(
            new GraphQLError(gqlErr.message, {
              originalError: gqlErr.originalError ?? (raw instanceof Error ? raw : undefined),
              nodes: gqlErr.nodes,
              source: gqlErr.source,
              positions: gqlErr.positions,
              path: [...fieldPath, ...suffix],
              extensions: gqlErr.extensions,
            }),
          );
        }
        assignResolveToField(parent, null);
        if (parent === ctx.data) {
          maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, clientFieldName);
        }
      };
      // Only real Error / GraphQLError — duck-typed `{message,extensions}` JSON
      // scalars must not be treated as GraphQL errors.
      if (value instanceof Error) {
        pushFieldError(value);
        return;
      }
      // Extract first (list projection + index walk), then harvest embedded
      // GraphQLError leaves along the gateway path and re-annotate / coerce.
      const extracted = extractResolveToResult(value, resultPath);
      if (extracted instanceof Error) {
        pushFieldError(extracted);
        return;
      }
      const primaryPath = [...(gatewayPaths[0] ?? []), responseKey];
      // Relocate embedded errors onto the gateway field path (post-resultPath
      // extract) and fan out to every shared-parent response location.
      const harvestedErrors: Error[] = [];
      const harvested = harvestEmbeddedErrors(
        extracted,
        primaryPath,
        harvestedErrors,
        undefined,
        true,
        resultPath ? parseResolveToResultSegments(resultPath) : undefined,
      );
      for (const err of harvestedErrors) {
        const gqlErr = err instanceof GraphQLError ? err : new GraphQLError(String(err));
        const suffix =
          Array.isArray(gqlErr.path) &&
          gqlErr.path.length >= primaryPath.length &&
          primaryPath.every((seg, i) => gqlErr.path![i] === seg)
            ? gqlErr.path.slice(primaryPath.length)
            : [];
        for (const gatewayPath of gatewayPaths) {
          ctx.errors.push(
            new GraphQLError(gqlErr.message, {
              originalError: gqlErr.originalError ?? (err instanceof Error ? err : undefined),
              nodes: gqlErr.nodes,
              source: gqlErr.source,
              positions: gqlErr.positions,
              path: [...gatewayPath, responseKey, ...suffix],
              extensions: gqlErr.extensions,
            }),
          );
        }
      }
      // Do not unwrapNullabilityAliases here — delegate already handled overlap
      // aliases; a second unwrap would rename client `_nullable_*` response keys.
      let written = prepareResolveToWriteValue(harvested, gatewayFieldType, node.subschema);
      // `resultPath` extraction yields wire leaves (delegation parsed the
      // wrapper object, not the projected child). Coerce once before marking
      // LOCAL_ROOT_LEAF so projection does not serialize wire as internal.
      if (
        resultPath &&
        written != null &&
        gatewayFieldType != null &&
        isLeafOutputType(gatewayFieldType)
      ) {
        written = coerceProjectedResolveToLeaf(written, gatewayFieldType);
      }
      assignResolveToField(parent, written);
      // Root scalar resolveToWrite: mark LOCAL_ROOT_LEAF_KEYS like Island leaves
      // so mixed Fetch siblings don't re-parse the internal value.
      if (
        parent === ctx.data &&
        written != null &&
        gatewayFieldType != null &&
        isLeafOutputType(gatewayFieldType)
      ) {
        markLocalRootLeafKey(ctx.data, responseKey);
      }
      if (parent === ctx.data && written == null) {
        maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, clientFieldName);
      }
    };
    const jobs = parentsWithPaths.map(({ parent, gatewayPaths }) => {
      // Root `@resolveTo` parents are `ctx.data` (empty bag); `{root.*}` must
      // read only GraphQL rootValue — never fall back to sibling mutation
      // results already written into `ctx.data`.
      const isRootParent = parent === ctx.data && gatewayPaths.every(p => p.length === 0);
      const rootArgSource: Record<string, any> = isRootParent
        ? ctx.rootValue != null && typeof ctx.rootValue === 'object'
          ? (ctx.rootValue as Record<string, any>)
          : Object.create(null)
        : parent;
      const primaryPath = gatewayPaths[0] ?? [];
      // Gateway GraphQLResolveInfo for `{info.*}` (classic additionalResolvers
      // bind the stitched field, not the remote root field). Keep `returnType`
      // only on the interpolator copy — `delegateToSchema` must not inherit the
      // gateway field's returnType or it skips remote type validation.
      const gatewayParentType =
        declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))
          ? declaringType
          : getDefinedRootType(ctx.schema, ctx.operation.operation);
      // Stamp leaf typename so `{info.path.typename}` resolves to the gateway
      // parent (e.g. Target), not undefined / Query.
      const infoPath = responsePathFromSegments(
        [...primaryPath, responseKey],
        gatewayParentType.name,
      );
      const infoBase = {
        schema: ctx.schema,
        parentType: gatewayParentType,
        fieldName: clientFieldName,
        fieldNodes: clientFieldNode ? [clientFieldNode] : [sourceField],
        fragments: ctx.fragments,
        operation: ctx.operation,
        variableValues: ctx.variableValues,
        path: infoPath ?? {
          typename: gatewayParentType.name,
          key: responseKey,
          prev: undefined,
        },
        rootValue: ctx.rootValue,
      };
      const interpolationInfo = {
        ...infoBase,
        returnType: gatewayFieldType,
      };
      const args: Record<string, any> = {};
      if (sourceArgTemplates && Object.keys(sourceArgTemplates).length) {
        // Same resolverData shape as classic additionalResolvers / deeplySetArgs.
        const resolverData = {
          root: rootArgSource,
          args: fieldArgs,
          context: ctx.contextValue,
          info: interpolationInfo,
          env: typeof process !== 'undefined' ? process.env : {},
        };
        for (const [argPath, template] of Object.entries(sourceArgTemplates)) {
          deepSetPath(args, argPath, stringInterpolator.parse(template, resolverData));
        }
      } else {
        if (argsFromParent) {
          for (const [argName, parentKey] of Object.entries(argsFromParent)) {
            // Flat key or dotted path (`account.id`) from plan-time templates.
            args[argName] = parentKey.includes('.')
              ? parentKey
                  .split('.')
                  .reduce((cur: any, seg) => (cur == null ? cur : cur[seg]), rootArgSource)
              : rootArgSource[parentKey];
          }
        }
        if (argsFromFieldArgs) {
          for (const [argName, argsKey] of Object.entries(argsFromFieldArgs)) {
            args[argName] = argsKey.includes('.')
              ? argsKey
                  .split('.')
                  .reduce((cur: any, seg) => (cur == null ? cur : cur[seg]), fieldArgs)
              : fieldArgs[argsKey];
          }
        }
      }
      const hopOperation = sourceOperation ?? OperationTypeNode.QUERY;
      const hopReturnType = resolveToHopReturnType(
        node.subschema,
        hopOperation,
        sourceField.name.value,
      );
      return handleMaybePromise(
        () =>
          delegateToSchema({
            schema: node.subschema,
            operation: hopOperation,
            fieldName: sourceField.name.value,
            args,
            selectionSet: sourceField.selectionSet,
            context: ctx.contextValue,
            info: infoBase as any,
            returnType: hopReturnType,
            skipTypeMerging: true,
          }),
        value => writeResolveTo(parent, gatewayPaths, value),
        err => {
          const gqlErr = errorFromFetchThrow(err, node.subschema, responseKey, sourceField);
          for (const gatewayPath of gatewayPaths) {
            ctx.errors.push(
              new GraphQLError(gqlErr.message, {
                originalError: gqlErr.originalError ?? (err instanceof Error ? err : undefined),
                nodes: gqlErr.nodes,
                source: gqlErr.source,
                positions: gqlErr.positions,
                path: [...gatewayPath, responseKey],
                extensions: gqlErr.extensions,
              }),
            );
          }
          assignResolveToField(parent, null);
          if (parent === ctx.data) {
            maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, clientFieldName);
          }
        },
      );
    });
    return awaitMaybePromises(jobs);
  }

  if (node.rootField) {
    const responseKey = node.rootField.alias?.value ?? node.rootField.name.value;
    const rootFieldNode = node.rootField;
    const writeRootResult = (value: any, errors: readonly GraphQLError[] = []) => {
      if (errors.length) {
        // Skip merge-key leaves when expanding whole-root throws so shared-root
        // Parallel failures land on payload fields (`fail`) not keys (`id`).
        const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
        const fieldDef = rootType.getFields()[rootFieldNode.name.value];
        const returnTypeName = fieldDef ? getNamedType(fieldDef.type).name : undefined;
        const mergeSel =
          returnTypeName != null ? node.subschema.merge?.[returnTypeName]?.selectionSet : undefined;
        const skipKeys =
          typeof mergeSel === 'string'
            ? mergeSel
                .replace(/[{}]/g, ' ')
                .split(/\s+/)
                .filter(k => k && k !== '__typename')
            : [];
        ctx.errors.push(
          ...locateRootFieldErrors(errors as GraphQLError[], responseKey, rootFieldNode, skipKeys),
        );
      }
      if (value !== undefined) {
        const annotated = annotateValue(unwrapNullabilityAliases(value), errors, node.subschema);
        if (annotated != null) {
          const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
          const fieldDef = rootType.getFields()[rootFieldNode.name.value];
          if (fieldDef) {
            stampConcreteTypename(annotated, fieldDef.type);
          }
        }
        // Root data bag must carry OBJECT_SUBSCHEMA so projection treats Fetch
        // root leaves (including scalars) as wire — annotateValue cannot stamp
        // primitives. Local Island keys still force fromSubgraph=false in projection.
        stampSubschema(ctx.data, node.subschema);
        if (responseKey in ctx.data) {
          ctx.data[responseKey] = mergeRootValues(ctx.data[responseKey], annotated);
        } else {
          ctx.data[responseKey] = annotated;
        }
        // Root Query results (users / topProducts) share entity IDs with later
        // nested stubs — seed reuse so overlapping `_entities` hops skip HTTP.
        {
          const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
          const fieldDef = rootType.getFields()[rootFieldNode.name.value];
          seedEntityReuseFromRootValue(ctx, node.subschema, annotated, fieldDef?.type);
        }
      } else if (errors.length && !(responseKey in ctx.data)) {
        // Subgraph down / errors-only result: expose null for the root key
        // so finalizeRootResult can apply nullability bubbling.
        ctx.data[responseKey] = null;
      }
      maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, rootFieldNode.name.value);
    };

    const writeRootThrowFailure = (err: unknown) => {
      ctx.errors.push(errorFromFetchThrow(err, node.subschema, responseKey, rootFieldNode));
      if (!(responseKey in ctx.data)) {
        ctx.data[responseKey] = null;
      }
      maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, rootFieldNode.name.value);
    };

    // Rename / encapsulate / defer transforms need delegateToSchema —
    // prebuilt documents use gateway field names and would miss subgraph renames.
    // Match Hive #2734: fieldName = schema field name, write returned value.
    if (node.subschema.transforms?.length) {
      const hopSubschema = node.subschema;
      const rootType = getDefinedRootType(ctx.schema, ctx.operation.operation);
      const fieldDef = rootType.getFields()[rootFieldNode.name.value];
      ensureUsedVariableValues(
        collectUsedVariableNames(rootFieldNode),
        ctx.variableValues,
        ctx.variableDefaults,
      );
      const args = fieldDef
        ? getArgumentValues(
            fieldDef,
            rootFieldNode,
            asGetArgumentValuesVariables(ctx.variableValues),
          )
        : {};
      const info = {
        ...(ctx.infoStub as any),
        schema: ctx.schema,
        parentType: rootType,
        returnType: fieldDef?.type,
        fieldName: rootFieldNode.name.value,
        fieldNodes: [rootFieldNode],
        fragments: ctx.fragments,
        operation: ctx.operation,
        variableValues: ctx.variableValues,
        path: { typename: rootType.name, key: responseKey, prev: undefined },
        rootValue: ctx.rootValue,
      };
      return handleMaybePromise(
        () =>
          delegateToSchema({
            schema: hopSubschema,
            operation: ctx.operation.operation,
            fieldName: rootFieldNode.name.value,
            args,
            selectionSet: rootFieldNode.selectionSet,
            context: ctx.contextValue,
            info: info as any,
            skipTypeMerging: true,
          }),
        value => writeRootResult(value),
        writeRootThrowFailure,
      );
    }

    // Plan prebuilds documents (both @skip/@include Condition branches).
    // Execute only selects the hop and binds variables — never rebuilds docs.
    const document = node.document;
    if (!document) {
      return writeRootThrowFailure(
        new GraphQLError(`Missing prebuilt document for root field ${rootFieldNode.name.value}`, {
          extensions: { code: 'MISSING_STITCH_PLAN_DOCUMENT' },
        }),
      );
    }
    let variables: Record<string, any> | undefined;
    if (node.variableNames?.length) {
      variables = Object.create(null);
      for (const name of node.variableNames) {
        ensureVariableValue(ctx.variableValues, name, ctx.variableDefaults);
        if (!shouldForwardRawHopVariable(ctx, name)) {
          continue;
        }
        // `!== undefined` skips Yoga own-prop ghosts (no need to delete them).
        if (
          Object.prototype.hasOwnProperty.call(ctx.variableValues, name) &&
          ctx.variableValues[name] !== undefined
        ) {
          // Prefer wire/source value for subgraph JSON (enum names, not internals).
          const wire = ctx.wireVariableValues;
          variables[name] =
            wire != null &&
            Object.prototype.hasOwnProperty.call(wire, name) &&
            wire[name] !== undefined
              ? wire[name]
              : ctx.variableValues[name];
        }
      }
    }

    const request: ExecutionRequest = {
      document,
      variables,
      context: ctx.contextValue,
      rootValue: node.subschema.rootValue ?? ctx.rootValue,
      operationType: ctx.operation.operation,
      operationName: ctx.operation.name?.value,
      signal: ctx.signal,
      subgraphName: node.subschema.name,
    };

    return handleMaybePromise(
      () => executor(request) as MaybePromise<ExecutionResult>,
      (result: ExecutionResult) => {
        const located = result.errors?.length ? (result.errors as GraphQLError[]) : [];
        if (result.data && responseKey in result.data) {
          writeRootResult(result.data[responseKey], located);
        } else {
          writeRootResult(undefined, located);
        }
      },
      writeRootThrowFailure,
    );
  }

  const flattenPaths = node.flattenPaths;
  if (!node.entityTypeName || !flattenPaths?.length) {
    return;
  }

  // Federation `@fromContext` hops collect ancestors themselves and group by
  // context tuples — do not fall through to representation-only batching.
  if (node.contextArguments?.length) {
    return tryExecuteEntitiesBatchWithContext(node, node.subschema, ctx);
  }

  // Cast/Flatten: hydrate parents matching this entity type, including
  // concrete implementers of an @interfaceObject interface (User -> NodeWithName)
  // and union merge stubs (StubMajor under Major) — shared with BatchFetch.
  // Retain concrete gateway paths (with list indices) for batch error remap.
  let parentsWithPaths: ParentWithGatewayPath[] = [];
  const seen = new Set<Record<string, any>>();
  for (const path of flattenPaths) {
    for (const { entity: p, gatewayPath } of collectEntitiesAtPathWithPaths(ctx.data, path)) {
      if (matchEntityParent(p, node.entityTypeName, ctx.schema) && !seen.has(p)) {
        seen.add(p);
        parentsWithPaths.push({ parent: p, gatewayPath });
      }
    }
  }
  if (!parentsWithPaths.length) {
    return;
  }

  // Always-on entity reuse (queries): copy by rep-hash / parent leaves, skip HTTP.
  if (entityReuseAllowed(ctx)) {
    parentsWithPaths = parentsWithPaths.filter(
      ({ parent: p }) =>
        !tryReuseEntityIntoParent(ctx, node.subschema, node.entityTypeName!, p, node.selectionSet),
    );
    if (!parentsWithPaths.length) {
      return;
    }
  }
  const parents: Array<Record<string, any>> = parentsWithPaths.map(pp => pp.parent);

  const stitchingInfo = ctx.schema.extensions?.stitchingInfo as StitchingInfo | undefined;
  const mergedTypeInfo = stitchingInfo?.mergedTypes[node.entityTypeName];
  if (!mergedTypeInfo) {
    return;
  }

  const type = ctx.schema.getType(node.entityTypeName);
  // Object types, @interfaceObject interfaces, and merged unions (Major) all
  // carry merge resolvers.
  if (!isObjectType(type) && !isInterfaceType(type) && !isUnionType(type)) {
    return;
  }

  // Execute the planned target directly instead of re-running
  // delegationPlanBuilder, which can mark the hop non-proxiable based on
  // source *schema* keys even when the parent object already has them.
  const resolver = mergedTypeInfo.resolvers.get(node.subschema);
  if (!resolver) {
    // Fall back to mergeFields when no explicit merge resolver is registered.
    const planningParentField: FieldNode = {
      kind: Kind.FIELD,
      name: { kind: Kind.NAME, value: node.entityTypeName },
      selectionSet: node.selectionSet,
    };
    const jobs: MaybePromise<any>[] = [];
    for (const parent of parents) {
      const sourceSubschema =
        ((parent as any)[OBJECT_SUBSCHEMA_SYMBOL] as Subschema | undefined) ?? node.subschema;
      const info = {
        ...(ctx.infoStub as any),
        schema: ctx.schema,
        parentType: type,
        returnType: type,
        fieldName: node.entityTypeName,
        fieldNodes: [planningParentField],
        fragments: ctx.fragments,
        operation: ctx.operation,
        variableValues: ctx.variableValues,
        path: {
          typename: node.entityTypeName,
          key: flattenPaths[0]!.at(-1),
          prev: undefined,
        },
      };
      jobs.push(
        mergeFields(mergedTypeInfo, parent, sourceSubschema, ctx.contextValue, info, [
          planningParentField,
        ]),
      );
    }
    return handleMaybePromise(
      () => awaitMaybePromises(jobs),
      () => {
        for (const parent of parents) {
          stampSubschema(parent, node.subschema);
          rememberEntityForReuse(ctx, node.subschema, node.entityTypeName!, parent);
        }
      },
    );
  }

  const info = {
    ...(ctx.infoStub as any),
    schema: ctx.schema,
    parentType: type,
    returnType: type,
    fieldName: node.entityTypeName,
    fieldNodes: [
      {
        kind: Kind.FIELD,
        name: { kind: Kind.NAME, value: node.entityTypeName },
        selectionSet: node.selectionSet,
      },
    ],
    fragments: ctx.fragments,
    operation: ctx.operation,
    variableValues: ctx.variableValues,
    path: {
      typename: node.entityTypeName,
      key: flattenPaths[0]!.at(-1),
      prev: undefined,
    },
  };

  const hopSubschema = node.subschema;

  // Hive-style: one batched _entities hop for all parents (single
  // batchDelegateToSchema / DataLoader batch instead of N resolver entries).
  const batched = tryExecuteEntitiesBatch(node, parentsWithPaths, hopSubschema, ctx);
  if (batched !== undefined) {
    return batched;
  }

  // Dedupe same-rep parents within this hop (classic args merges have no
  // argsFromKeys batch path). Resolve once per representation hash, fan out.
  // Keep each sibling's gatewayPath so failures report every affected path
  // (['books', 0, 'title'] and ['books', 1, 'title']), not only flattenPaths[0].
  const groups = new Map<string, ParentWithGatewayPath[]>();
  const unhashed: ParentWithGatewayPath[] = [];
  for (const pp of parentsWithPaths) {
    const hash = representationHash(pp.parent, hopSubschema, node.entityTypeName!);
    if (!hash) {
      unhashed.push(pp);
      continue;
    }
    let list = groups.get(hash);
    if (!list) {
      list = [];
      groups.set(hash, list);
    }
    list.push(pp);
  }

  const resolveInto = (primary: ParentWithGatewayPath, siblings: ParentWithGatewayPath[]) => {
    const keyFields = mergeKeyFieldNames(mergedTypeInfo.selectionSets.get(hopSubschema));
    // Explicit null-keys from a prior hop: skip without SATISFIABILITY_ERROR.
    if (keyFields.length && parentHasNullMergeKey(primary.parent, keyFields)) {
      return;
    }
    // Unresolvable leftover (bio needing email): do not call merge with
    // undefined keys — emit SATISFIABILITY_ERROR instead of a variable error.
    if (
      emitSatisfiabilityIfUnresolvable(
        ctx,
        primary.parent,
        hopSubschema,
        node.entityTypeName!,
        node.selectionSet,
        primary.gatewayPath,
        mergedTypeInfo,
      )
    ) {
      return;
    }
    return handleMaybePromise(
      () =>
        resolver(
          primary.parent,
          ctx.contextValue,
          info,
          hopSubschema,
          node.selectionSet,
          undefined,
          type as any,
        ),
      resolverResult => {
        if (resolverResult == null || typeof resolverResult !== 'object') {
          const stitchingInfo = ctx.schema.extensions?.stitchingInfo as StitchingInfo | undefined;
          for (const { parent: p } of siblings) {
            markNullEntityKeys(
              p,
              hopSubschema,
              node.entityTypeName!,
              stitchingInfo,
              node.selectionSet,
            );
          }
          return;
        }
        if (resolverResult instanceof Error) {
          // Stamp per requested leaf at every grouped gateway path.
          for (const { gatewayPath } of siblings) {
            pushMergeFailureErrors(ctx, resolverResult, gatewayPath, node.selectionSet);
          }
          return;
        }
        const entity = resolverResult as Record<string, any>;
        for (const { parent: p } of siblings) {
          mergeEntityIntoParent(p, entity, ctx.schema, node.subschema, ctx);
          rememberEntityForReuse(ctx, node.subschema, node.entityTypeName!, p);
        }
      },
      err => {
        // Subschema down / reject: keep parent object and record field errors
        // instead of failing the whole plan (microservice-down parity).
        for (const { gatewayPath } of siblings) {
          pushMergeFailureErrors(ctx, err, gatewayPath, node.selectionSet);
        }
      },
    );
  };

  const jobs: MaybePromise<any>[] = [];
  for (const group of groups.values()) {
    jobs.push(resolveInto(group[0]!, group));
  }
  for (const pp of unhashed) {
    jobs.push(resolveInto(pp, [pp]));
  }

  return handleMaybePromise(
    () => awaitMaybePromises(jobs),
    () => undefined,
  );
}

/**
 * Batched type-merge hop: project keys once, one merge-field call for all
 * parents, index-merge. Uses MergedTypeConfig (`fieldName`/`argsFromKeys`) -
 * federation `_entities` or plain stitching `usersByIds` alike.
 */
function tryExecuteEntitiesBatch(
  node: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  parentsWithPaths: ParentWithGatewayPath[],
  hopSubschema: Subschema,
  ctx: BackboneExecutionContext,
): MaybePromise<void> | undefined {
  const typeName = node.entityTypeName!;
  const entry = getBatchedMergeEntry(hopSubschema, typeName);
  if (!entry) {
    return undefined;
  }

  // Raw-batch eligibility before missing-key preflight so the classic path
  // reports its own errors when this Fetch is ineligible for raw batch.
  if (!(node.document && isLeafOnlySelection(node.selectionSet))) {
    return undefined;
  }

  const parents = parentsWithPaths.map(pp => pp.parent);
  const parentGatewayPaths = parentsWithPaths.map(pp => pp.gatewayPath);

  const stitchingInfo = ctx.schema.extensions?.stitchingInfo as StitchingInfo | undefined;
  const mergedTypeInfo = stitchingInfo?.mergedTypes[typeName];
  const keyFn = entry.key;
  const cacheKeyFn = entry.dataLoaderOptions?.cacheKeyFn;
  const keys: any[] = [];
  const identityToIndex = new Map<string, number>();
  const parentKeyIndex: number[] = new Array(parents.length);
  let anyUnsatisfiable = false;
  for (let i = 0; i < parents.length; i++) {
    // Explicit null-keys (prior hop returned null entity): skip silently.
    if (mergedTypeInfo) {
      const keyFields = mergeKeyFieldNames(mergedTypeInfo.selectionSets.get(hopSubschema));
      if (keyFields.length && parentHasNullMergeKey(parents[i]!, keyFields)) {
        parentKeyIndex[i] = -1;
        continue;
      }
    }
    // Missing merge keys → SATISFIABILITY (not a batch with undefined keys).
    if (
      mergedTypeInfo &&
      emitSatisfiabilityIfUnresolvable(
        ctx,
        parents[i]!,
        hopSubschema,
        typeName,
        node.selectionSet,
        parentGatewayPaths[i] ?? node.flattenPaths?.[0] ?? [],
        mergedTypeInfo,
      )
    ) {
      parentKeyIndex[i] = -1;
      anyUnsatisfiable = true;
      continue;
    }
    const key = keyFn(parents[i]!);
    if (key == null) {
      parentKeyIndex[i] = -1;
      continue;
    }
    const identity = cacheKeyFn != null ? String(cacheKeyFn(key)) : JSON.stringify(key);
    let idx = identityToIndex.get(identity);
    if (idx == null) {
      idx = keys.length;
      identityToIndex.set(identity, idx);
      keys.push(key);
    }
    parentKeyIndex[i] = idx;
  }
  if (!keys.length) {
    // All parents unsatisfiable / missing keys: errors already emitted when
    // applicable. Return a no-op (not `undefined`) so the caller does not fall
    // through to per-parent resolveInto and re-hit the same missing keys.
    return anyUnsatisfiable ? Promise.resolve() : undefined;
  }

  const mergeResults = (results: any) => {
    if (!Array.isArray(results)) {
      if (results instanceof Error) {
        for (let i = 0; i < parents.length; i++) {
          if (parentKeyIndex[i]! < 0) {
            continue;
          }
          pushMergeFailureErrors(ctx, results, parentGatewayPaths[i] ?? [], node.selectionSet);
        }
      }
      return;
    }
    for (let i = 0; i < parents.length; i++) {
      const ki = parentKeyIndex[i]!;
      if (ki < 0) {
        continue;
      }
      const entity = results[ki];
      if (entity instanceof Error) {
        // Error array from things(ids): stamp onto each leaf at this parent's
        // concrete gateway path (['books', 1, 'title']) — not flattenPaths[0].
        pushMergeFailureErrors(ctx, entity, parentGatewayPaths[i] ?? [], node.selectionSet);
        continue;
      }
      if (entity == null || typeof entity !== 'object') {
        markNullEntityKeys(
          parents[i]!,
          hopSubschema,
          typeName,
          ctx.schema.extensions?.stitchingInfo as StitchingInfo | undefined,
          node.selectionSet,
        );
        continue;
      }
      mergeEntityIntoParent(
        parents[i]!,
        entity as Record<string, any>,
        ctx.schema,
        node.subschema,
        ctx,
      );
      rememberEntityForReuse(ctx, node.subschema, node.entityTypeName!, parents[i]!);
    }
  };

  const args = bindMergeHopVariables(
    entry.argsFromKeys(keys) as Record<string, any>,
    node.variableNames,
    ctx,
    node.mergeVariableName,
  );
  const executor = getSubschemaExecutor(hopSubschema);
  return handleMaybePromise(
    () =>
      executor({
        document: node.document!,
        variables: args,
        context: ctx.contextValue,
        rootValue: hopSubschema.rootValue ?? ctx.rootValue,
        operationType: OperationTypeNode.QUERY,
        signal: ctx.signal,
        subgraphName: hopSubschema.name,
      } satisfies ExecutionRequest) as MaybePromise<ExecutionResult>,
    (result: ExecutionResult) => {
      if (result.errors?.length) {
        // Remap batch merge-field paths (`_entities.1.title`) onto every parent
        // whose key index matches, using that parent's concrete gateway path
        // (list indices included) — not flattenPaths[0] alone.
        const mergeField = entry.fieldName;
        for (const error of result.errors as GraphQLError[]) {
          const path = error.path;
          if (path?.length && path[0] === mergeField && typeof path[1] === 'number') {
            const keyIdx = path[1] as number;
            let remapped = false;
            for (let i = 0; i < parents.length; i++) {
              if (parentKeyIndex[i] !== keyIdx) {
                continue;
              }
              const gatewayPrefix = parentGatewayPaths[i] ?? [mergeField];
              ctx.errors.push(relocatedError(error, [...gatewayPrefix, ...path.slice(2)]));
              remapped = true;
            }
            if (!remapped) {
              ctx.errors.push(error);
            }
          } else if (path?.length === 1 && path[0] === mergeField) {
            // Whole-entity throw (userById failure): relocate onto each
            // requested leaf for every active parent, not the entity root.
            for (let i = 0; i < parents.length; i++) {
              if (parentKeyIndex[i]! < 0) {
                continue;
              }
              pushMergeFailureErrors(
                ctx,
                error,
                parentGatewayPaths[i] ?? [mergeField],
                node.selectionSet,
              );
            }
          } else {
            ctx.errors.push(error);
          }
        }
      }
      let payload = result.data?.[entry.fieldName];
      // Errors-only responses leave payload undefined; do not call unwrap
      // callbacks that assume an array (mergeResults already no-ops on absent).
      if (entry.valuesFromResults != null && payload != null) {
        payload = entry.valuesFromResults(payload, keys);
      }
      mergeResults(payload);
    },
  );
}

function executeIslandNode(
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
        for (const p of collectEntitiesAtPath(ctx.data, path)) {
          if (
            p != null &&
            typeof p === 'object' &&
            !seen.has(p) &&
            parentMatchesIslandType(p, parentType, ctx.schema)
          ) {
            seen.add(p);
            p[responseKey] = typename;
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
    const parents: Array<Record<string, any>> = [];
    const seen = new Set<Record<string, any>>();
    for (const path of flattenPaths) {
      for (const p of collectEntitiesAtPath(ctx.data, path)) {
        if (
          p != null &&
          typeof p === 'object' &&
          !seen.has(p) &&
          parentMatchesIslandType(p, parentType, ctx.schema)
        ) {
          seen.add(p);
          parents.push(p);
        }
      }
    }
    if (!parents.length) {
      return;
    }
    const jobs = parents.map(parent => {
      // Prefer the first flatten path as the gateway path prefix so
      // checkResultAndHandleErrors relocates nested subgraph errors onto
      // `propertyById.bookings.*` rather than a bare `bookings.*`.
      const pathSegments: Array<string | number> = [...(flattenPaths[0] ?? []), responseKey];
      const info = {
        ...(ctx.infoStub as any),
        schema: ctx.schema,
        parentType,
        returnType: field.type,
        fieldName,
        fieldNodes: [node.fieldNode],
        fragments: ctx.fragments,
        operation: ctx.operation,
        variableValues: ctx.variableValues,
        path: responsePathFromSegments(pathSegments, node.parentTypeName),
      };
      // Call via `{ [fieldName]: resolve }[fieldName](...)` so V8 stacks keep
      // `at Object.throwMe` (classic graphql-js / getMesh stack-trace parity).
      const callResolve = { [fieldName]: resolve! }[fieldName]!;
      return handleMaybePromise(
        () => callResolve(parent, args, ctx.contextValue, info),
        result => {
          const harvested = harvestEmbeddedErrors(result, pathSegments, ctx.errors);
          // Same Shared-parent dual-write merge as resolveToWrite: keep both
          // composite selections when overlapping interface Islands match.
          // Seeded parent properties are not prior plan writes — replace those.
          if (
            harvested != null &&
            isPlanResolvedField(parent, responseKey) &&
            Object.prototype.hasOwnProperty.call(parent, responseKey) &&
            parent[responseKey] != null
          ) {
            parent[responseKey] = mergeRootValues(parent[responseKey], harvested);
          } else {
            parent[responseKey] = harvested;
          }
          markPlanResolvedField(parent, responseKey);
        },
        err => {
          ctx.errors.push(errorFromIslandThrow(err, responseKey, node.fieldNode));
          parent[responseKey] = null;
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
    ...(ctx.infoStub as any),
    schema: ctx.schema,
    parentType: rootType,
    returnType: field.type,
    fieldName,
    fieldNodes: [node.fieldNode],
    fragments: ctx.fragments,
    operation: ctx.operation,
    variableValues: ctx.variableValues,
    path: responsePathFromSegments(rootPathSegments, rootType.name),
  };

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

type ExecutableHop = ScheduledHop;

function rootResponseKey(hop: Extract<StitchPlanNode, { kind: 'Fetch' }>): string | null {
  if (!hop.rootField) {
    return null;
  }
  // Per-parent `@resolveTo` hops look like root Fetches (rootField set) but
  // must not enter runSameKeyRootFetches (that replaces ctx.data with {}).
  if (hop.resolveToWrite) {
    return null;
  }
  return hop.rootField.alias?.value ?? hop.rootField.name.value;
}

function entityPathKey(hop: Extract<StitchPlanNode, { kind: 'Fetch' }>): string | null {
  if (!hop.entityTypeName) {
    return null;
  }
  return JSON.stringify(hop.flattenPaths ?? null);
}

function selectedEntityFields(hop: Extract<StitchPlanNode, { kind: 'Fetch' }>): Set<string> {
  const names = new Set<string>();
  for (const sel of hop.selectionSet.selections) {
    if (sel.kind === Kind.FIELD && sel.name.value !== '__typename') {
      names.add(sel.name.value);
    }
  }
  return names;
}

function runOneHop(hop: ExecutableHop, ctx: BackboneExecutionContext): MaybePromise<void> {
  if (!evaluateRunIf(hop.runIf, ctx.variableValues, ctx.variableDefaults)) {
    return;
  }
  if (hop.kind === 'BatchFetch') {
    return executeBatchFetchNode(hop, ctx);
  }
  if (hop.kind === 'Island') {
    return executeIslandNode(hop, ctx);
  }
  return executeFetchNode(hop, ctx);
}

/** Top-level response keys selected under a root Fetch (skip __typename). */
function rootFetchTopFields(fetch: Extract<StitchPlanNode, { kind: 'Fetch' }>): string[] {
  const sels = fetch.rootField?.selectionSet?.selections ?? [];
  const names: string[] = [];
  for (const s of sels) {
    if (s.kind === Kind.FIELD && s.name.value !== '__typename') {
      names.push(s.alias?.value ?? s.name.value);
    }
  }
  return names;
}

/**
 * True when a failed sibling's selection still shows as null/missing on the
 * merged object (e.g. downed subgraph left `subgraph2: null`). List roots that
 * another sibling already filled do not count as holes.
 */
function failedFetchExplainsHole(
  fetch: Extract<StitchPlanNode, { kind: 'Fetch' }>,
  merged: any,
): boolean {
  if (merged == null) {
    return true;
  }
  if (Array.isArray(merged)) {
    return false;
  }
  if (typeof merged !== 'object') {
    return false;
  }
  for (const name of rootFetchTopFields(fetch)) {
    if (merged[name] == null) {
      return true;
    }
  }
  return false;
}

/**
 * Shared-root Parallel: isolate per-subgraph errors then deep-merge (provides /
 * union-intersection - one owner errors while another returns data).
 *
 * Lift sibling errors only when they explain a hole in the merged object (or
 * every sibling failed). Drop speculative-subgraph errors when another owner
 * already filled the selection (@provides / union probes).
 */
function runSameKeyRootFetches(
  fetches: Array<Extract<StitchPlanNode, { kind: 'Fetch' }>>,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  // Grouped shared-root path bypasses executeHop's runIf check; filter here.
  const runnable = fetches.filter(child =>
    evaluateRunIf(child.runIf, ctx.variableValues, ctx.variableDefaults),
  );
  if (!runnable.length) {
    return;
  }
  const responseKey = rootResponseKey(runnable[0]!)!;
  const jobs = runnable.map(child => {
    const childErrors: any[] = [];
    const childCtx: BackboneExecutionContext = {
      ...ctx,
      data: {},
      errors: childErrors,
    };
    return handleMaybePromise(
      () => executeFetchNode(child, childCtx),
      () => ({
        data: childCtx.data[responseKey],
        errors: childErrors,
      }),
    );
  });
  return handleMaybePromise(
    () => allMaybePromises(jobs),
    (parts: Array<{ data: any; errors: any[] }>) => {
      let merged: any;
      for (const part of parts) {
        // Errors-only siblings set `data[responseKey] = null`; skip that null
        // so a successful sibling's object is not replaced by root null.
        if (part.data != null) {
          merged = mergeRootValues(merged, part.data);
        }
      }
      for (let i = 0; i < parts.length; i++) {
        const part = parts[i]!;
        if (!part.errors.length) {
          continue;
        }
        if (merged === undefined || failedFetchExplainsHole(runnable[i]!, merged)) {
          ctx.errors.push(...part.errors);
          // Stamp onto the merged ExternalObject so nested field resolves can
          // rethrow the original subgraph error (not a nullability bubble).
          if (merged != null && typeof merged === 'object') {
            const existing = (merged as any)[UNPATHED_ERRORS_SYMBOL] as any[] | undefined;
            (merged as any)[UNPATHED_ERRORS_SYMBOL] = existing?.length
              ? [...existing, ...part.errors]
              : [...part.errors];
          }
        }
      }
      if (merged !== undefined) {
        ctx.data[responseKey] = merged;
      } else if (parts.some(part => part.errors.length)) {
        // Every sibling failed or returned null - expose null for nullability
        // bubbling in finalizeRootResult.
        ctx.data[responseKey] = null;
      }
    },
  );
}

/**
 * Continuous dataflow dispatch from `dependsOn` / `completesIds`.
 *
 * Uses a cached {@link StitchPlanSchedule} when the hop set matches the plan
 * (no Condition). Same-key root Fetches that become ready together still share
 * isolated merge; overlapping same-path entity field writes in one ready flush
 * stay serialized so leaf merges cannot clobber each other.
 */
export function executeDataflowPlan(
  root: StitchPlanNode,
  ctx: BackboneExecutionContext,
  cachedSchedule?: StitchPlanSchedule,
): MaybePromise<void> {
  const hops: ExecutableHop[] = [];
  collectExecutableHops(root, hops, ctx.variableValues ?? {}, ctx.variableDefaults);
  if (!hops.length) {
    return;
  }
  if (!hops.every(h => h.id != null && h.dependsOn != null)) {
    throw new Error('Stitch plan hops missing id/dependsOn; annotateFetchDeps required');
  }

  const n = hops.length;
  const schedule =
    cachedSchedule && cachedSchedule.waits.length === n ? cachedSchedule : buildPlanSchedule(hops);
  const waits = freshWaits(schedule);
  const dependents = schedule.dependents;

  const ready: number[] = [];
  for (let i = 0; i < n; i++) {
    if (waits[i] === 0) {
      ready.push(i);
    }
  }

  let remaining = n;
  let inFlight = 0;
  let settled = false;
  let sawAsync = false;
  let failed = false;
  let pumping = false;
  const {
    promise: allDone,
    resolve: resolveAll,
    reject: rejectAll,
  } = Promise.withResolvers<void>();

  const tryFinish = () => {
    if (settled) {
      return;
    }
    if (remaining === 0 && inFlight === 0) {
      settled = true;
      resolveAll();
    }
  };

  const fail = (err: unknown) => {
    if (settled) {
      return;
    }
    settled = true;
    failed = true;
    rejectAll(err);
  };

  const release = (index: number) => {
    remaining--;
    for (const d of dependents[index]!) {
      waits[d]!--;
      if (waits[d] === 0) {
        ready.push(d);
      }
    }
  };

  /** Start work; on settle release dependents and pump. Re-entrant safe. */
  const track = (indices: number[], run: () => MaybePromise<void>) => {
    inFlight++;
    const result = handleMaybePromise(
      run,
      () => {
        for (const i of indices) {
          release(i);
        }
        inFlight--;
        pump();
        tryFinish();
      },
      err => {
        inFlight--;
        fail(err);
      },
    );
    if (isPromise(result)) {
      sawAsync = true;
    }
  };

  const pump = (): void => {
    if (settled || pumping) {
      return;
    }
    pumping = true;
    try {
      // Drain ready repeatedly so sync completions (via track -> release)
      // that push while we are pumping are picked up without recursion.
      for (;;) {
        if (!ready.length) {
          break;
        }
        // Snapshot current ready set as one flush so same-key root merges
        // and overlapping entity writes can be batched / serialized.
        const flush = ready.splice(0, ready.length);

        // After a non-null mutation root failure, skip remaining hops without
        // running them (no further side effects; data will be null anyway).
        if (ctx.abortRemainingHops) {
          for (const index of flush) {
            release(index);
          }
          continue;
        }

        const rootGroups = new Map<
          string,
          Array<{
            index: number;
            hop: Extract<StitchPlanNode, { kind: 'Fetch' }>;
          }>
        >();
        const rest: Array<{ index: number; hop: ExecutableHop }> = [];
        for (const index of flush) {
          const hop = hops[index]!;
          if (hop.kind === 'Fetch') {
            const key = rootResponseKey(hop);
            if (key != null) {
              let list = rootGroups.get(key);
              if (!list) {
                list = [];
                rootGroups.set(key, list);
              }
              list.push({ index, hop });
              continue;
            }
          }
          rest.push({ index, hop });
        }

        for (const group of rootGroups.values()) {
          if (group.length > 1) {
            track(
              group.map(g => g.index),
              () =>
                runSameKeyRootFetches(
                  group.map(g => g.hop),
                  ctx,
                ),
            );
          } else {
            rest.push(group[0]!);
          }
        }

        const entityByPath = new Map<
          string,
          Array<{
            index: number;
            hop: Extract<StitchPlanNode, { kind: 'Fetch' }>;
          }>
        >();
        const nonEntity: Array<{ index: number; hop: ExecutableHop }> = [];
        for (const item of rest) {
          if (item.hop.kind === 'Fetch') {
            const pk = entityPathKey(item.hop);
            if (pk != null) {
              let list = entityByPath.get(pk);
              if (!list) {
                list = [];
                entityByPath.set(pk, list);
              }
              list.push({
                index: item.index,
                hop: item.hop,
              });
              continue;
            }
          }
          nonEntity.push(item);
        }

        for (const group of entityByPath.values()) {
          let overlapping = false;
          if (group.length > 1) {
            const fieldSets = group.map(g => selectedEntityFields(g.hop));
            outer: for (let i = 0; i < fieldSets.length; i++) {
              for (let j = i + 1; j < fieldSets.length; j++) {
                for (const name of fieldSets[i]!) {
                  if (fieldSets[j]!.has(name)) {
                    overlapping = true;
                    break outer;
                  }
                }
              }
            }
          }
          if (overlapping) {
            // Serialize overlapping same-path writers; release as one unit.
            // Use runOneHop so runIf gates apply (same as non-overlapping path).
            track(
              group.map(g => g.index),
              () => {
                let chain: MaybePromise<void>;
                for (const item of group) {
                  chain = handleMaybePromise(
                    () => chain,
                    () => runOneHop(item.hop, ctx),
                  );
                }
                return chain;
              },
            );
          } else {
            for (const item of group) {
              nonEntity.push(item);
            }
          }
        }

        for (const item of nonEntity) {
          track([item.index], () => runOneHop(item.hop, ctx));
        }
      }

      if (remaining > 0 && inFlight === 0 && !ready.length) {
        // Incomplete dependsOn / schedule bug - do not hang.
        fail(
          new Error(
            'Stitch dataflow stalled: hops remain but none are ready (missing dependsOn edge?)',
          ),
        );
      }
    } finally {
      pumping = false;
    }
  };

  pump();
  tryFinish();
  // Sync success: nothing to await. Sync failure: return the rejected promise
  // so callers do not finalize as if the plan succeeded.
  if (settled && !sawAsync) {
    return failed ? allDone : undefined;
  }
  return allDone;
}

function matchEntityParent(
  parent: Record<string, any>,
  entityTypeName: string,
  schema: GraphQLSchema,
): boolean {
  if (parent == null) {
    return false;
  }
  if (parent.__typename === entityTypeName) {
    return true;
  }
  const entityType = schema.getType(entityTypeName);
  // Union merges (Major @merge): stubs from another subgraph (StubMajor) sit
  // at the flatten path with a member __typename that is not the union name.
  // Accept every parent at the path — path scoping is the Cast. Same rule as
  // standalone Fetch so BatchFetch does not drop StubMajor parents.
  if (isUnionType(entityType)) {
    return true;
  }
  // Typeless parents: only valid for @interfaceObject interface hops.
  // Concrete Cast (Cat vs Dog) must not claim every typeless list item.
  if (parent.__typename == null) {
    return isInterfaceType(entityType);
  }
  if (!isInterfaceType(entityType)) {
    return false;
  }
  const runtime = schema.getType(parent.__typename);
  return isObjectType(runtime) && runtime.getInterfaces().some(i => i.name === entityTypeName);
}

/**
 * Nested Island parents at a shared list path may be mixed concretes
 * (`User` + `Team`). Only invoke the resolver for objects that match the
 * Island's parent type (exact concrete, or interface implementers).
 */
function parentMatchesIslandType(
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

/** Plan flattenPaths share the same parent location as `abstractPath`. */
function resolveToWriteFlattenPathsOverlap(
  concretePaths: PathSegment[][] | undefined,
  abstractPath: PathSegment[],
): boolean {
  if (!concretePaths?.length) {
    return abstractPath.length === 0;
  }
  for (const cp of concretePaths) {
    if (cp.length === abstractPath.length && cp.every((seg, i) => seg === abstractPath[i])) {
      return true;
    }
  }
  return false;
}

/**
 * True when the plan includes an *active* resolveToWrite hop for `responseKey`
 * whose parentTypeName is exactly `concreteTypeName`: runIf must pass and
 * flattenPaths must match the abstract hop's parent path. Skipped `@include` /
 * different-path concretes do not suppress the interface Fetch.
 */
function planHasActiveConcreteResolveToWrite(
  ctx: BackboneExecutionContext,
  concreteTypeName: string | undefined,
  responseKey: string,
  abstractFlattenPath: PathSegment[],
): boolean {
  const planRoot = ctx.planRoot;
  if (!planRoot || !concreteTypeName) {
    return false;
  }
  const stack: StitchPlanNode[] = [planRoot];
  while (stack.length) {
    const n = stack.pop()!;
    if (
      n.kind === 'Fetch' &&
      n.resolveToWrite?.responseKey === responseKey &&
      n.parentTypeName === concreteTypeName &&
      evaluateRunIf(n.runIf, ctx.variableValues, ctx.variableDefaults) &&
      resolveToWriteFlattenPathsOverlap(n.flattenPaths, abstractFlattenPath)
    ) {
      return true;
    }
    // Concrete batch `@resolveTo` (keysArg) must also suppress the abstract hop.
    if (
      n.kind === 'BatchFetch' &&
      n.resolveToBatch?.responseKey === responseKey &&
      n.resolveToBatch.parentTypeName === concreteTypeName &&
      evaluateRunIf(n.runIf, ctx.variableValues, ctx.variableDefaults) &&
      resolveToWriteFlattenPathsOverlap(
        n.aliases.flatMap(a => a.flattenPaths),
        abstractFlattenPath,
      )
    ) {
      return true;
    }
    if (n.kind === 'Parallel' || n.kind === 'Sequence') {
      for (const c of n.nodes) {
        stack.push(c);
      }
    } else if (n.kind === 'Condition') {
      // Same arm selection as collectExecutableHops / the scheduler.
      const value = ensureVariableValue(ctx.variableValues, n.condition, ctx.variableDefaults);
      const taken = value === true ? n.ifClause : n.elseClause;
      if (taken) {
        stack.push(taken);
      }
    } else if ('continue' in n && n.continue) {
      stack.push(n.continue);
    }
  }
  return false;
}

/**
 * When an abstract resolveToWrite hop runs, detect concretes whose own field
 * `@resolveTo` names a different subgraph source than this hop (after stripping
 * `_encapsulated_<sourceName>_`). Also treat a different `sourceName` vs hop
 * subschema as a different source.
 */
function resolveToSourceTypeNameAsOperation(
  sourceTypeName: string | undefined,
  subschema: Subschema,
): OperationTypeNode | undefined {
  if (!sourceTypeName) {
    return undefined;
  }
  if (
    sourceTypeName === 'Query' ||
    sourceTypeName === 'Mutation' ||
    sourceTypeName === 'Subscription'
  ) {
    return sourceTypeName.toLowerCase() as OperationTypeNode;
  }
  const ss = subschema.schema;
  if (ss.getQueryType()?.name === sourceTypeName) {
    return OperationTypeNode.QUERY;
  }
  if (ss.getMutationType()?.name === sourceTypeName) {
    return OperationTypeNode.MUTATION;
  }
  if (ss.getSubscriptionType()?.name === sourceTypeName) {
    return OperationTypeNode.SUBSCRIPTION;
  }
  return undefined;
}

function clientFieldHasDifferentResolveToSource(
  parent: Record<string, any>,
  declaringType: GraphQLInterfaceType,
  schema: GraphQLSchema,
  hopRootField: FieldNode,
  clientFieldNode: FieldNode | undefined,
  hopSubschema: Subschema,
  hopOperation?: OperationTypeNode,
): boolean {
  const tn = parent.__typename;
  if (tn == null || tn === declaringType.name) {
    return false;
  }
  const concrete = schema.getType(tn);
  if (!isObjectType(concrete)) {
    return false;
  }
  const clientFieldName = clientFieldNode?.name.value ?? hopRootField.name.value;
  const field = concrete.getFields()[clientFieldName];
  if (!field) {
    return false;
  }
  const dirs = getDirectiveExtensions<{
    resolveTo: {
      sourceName?: string;
      sourceTypeName?: string;
      sourceFieldName?: string;
    };
  }>(field as any);
  const concreteResolveTo = dirs?.resolveTo?.[0];
  const concreteSource = concreteResolveTo?.sourceFieldName;
  if (!concreteResolveTo || !concreteSource) {
    return false;
  }
  if (
    concreteResolveTo.sourceName &&
    hopSubschema.name &&
    concreteResolveTo.sourceName !== hopSubschema.name
  ) {
    return true;
  }
  // Query vs Mutation (incl. renamed roots) with the same field name are
  // different sources — match planner identity via sourceTypeName / operation.
  if (hopOperation) {
    const concreteOp = resolveToSourceTypeNameAsOperation(
      concreteResolveTo.sourceTypeName,
      hopSubschema,
    );
    if (concreteOp != null && concreteOp !== hopOperation) {
      return true;
    }
  }
  const encPrefix = `_encapsulated_${concreteResolveTo.sourceName ?? ''}_`;
  const normalizedConcreteSource = concreteSource.startsWith(encPrefix)
    ? concreteSource.slice(encPrefix.length)
    : concreteSource;
  return normalizedConcreteSource !== hopRootField.name.value;
}

function collectAliasParents(
  ctx: BackboneExecutionContext,
  entityTypeName: string,
  flattenPaths: PathSegment[][],
): Array<Record<string, any>> {
  const parents: Array<Record<string, any>> = [];
  const seen = new Set<Record<string, any>>();
  for (const path of flattenPaths) {
    for (const p of collectEntitiesAtPath(ctx.data, path)) {
      if (matchEntityParent(p, entityTypeName, ctx.schema) && !seen.has(p)) {
        seen.add(p);
        parents.push(p);
      }
    }
  }
  return parents;
}

function projectRepresentations(
  parents: Array<Record<string, any>>,
  hopSubschema: Subschema,
  entityTypeName: string,
): {
  keys: any[];
  parentKeyIndex: number[];
  entry: {
    fieldName: string;
    key: (p: any) => any;
    argsFromKeys: (keys: ReadonlyArray<any>) => Record<string, any>;
  };
} | null {
  const entry = getBatchedMergeEntry(hopSubschema, entityTypeName);
  if (!entry) {
    return null;
  }
  const cacheKeyFn = entry.dataLoaderOptions?.cacheKeyFn;
  const keys: any[] = [];
  const identityToIndex = new Map<string, number>();
  const parentKeyIndex: number[] = new Array(parents.length);
  for (let i = 0; i < parents.length; i++) {
    const key = entry.key(parents[i]!);
    if (key == null) {
      parentKeyIndex[i] = -1;
      continue;
    }
    const identity = cacheKeyFn != null ? String(cacheKeyFn(key)) : JSON.stringify(key);
    let idx = identityToIndex.get(identity);
    if (idx == null) {
      idx = keys.length;
      identityToIndex.set(identity, idx);
      keys.push(key);
    }
    parentKeyIndex[i] = idx;
  }
  return {
    keys,
    parentKeyIndex,
    entry: {
      fieldName: entry.fieldName,
      key: entry.key,
      argsFromKeys: entry.argsFromKeys,
    },
  };
}

type BatchAliasPrep = {
  alias: string;
  entityTypeName: string;
  parents: Array<Record<string, any>>;
  parentKeyIndex: number[];
  /** Offset of this alias's keys inside the concatenated representations array. */
  keyOffset: number;
  keyCount: number;
};

/**
 * True when selection is only scalar/enum fields (+ __typename) - no nests or
 * field args. Inline fragments and `@include`/`@skip` are allowed: prebuilt
 * merge docs declare client variable defs (see buildBatchedMergeDocument).
 * Nested selections / field args still need Transformer / merge resolvers.
 */
function isLeafOnlySelection(selectionSet: SelectionSetNode): boolean {
  for (const sel of selectionSet.selections) {
    if (sel.kind === Kind.INLINE_FRAGMENT) {
      if (!sel.selectionSet || !isLeafOnlySelection(sel.selectionSet)) {
        return false;
      }
      continue;
    }
    if (sel.kind !== Kind.FIELD) {
      return false;
    }
    if (sel.name.value === '__typename') {
      continue;
    }
    if (sel.selectionSet || sel.arguments?.length) {
      return false;
    }
  }
  return true;
}

/**
 * Bind client vars from ctx onto merge-arg variables from argsFromKeys.
 * When the document uses a collision-free `mergeVariableName`, remap the
 * single argsFromKeys key onto that name before binding client variables so a
 * colliding client name cannot overwrite the merge keys.
 */
function bindMergeHopVariables(
  mergeArgs: Record<string, any>,
  clientVariableNames: readonly string[] | undefined,
  ctx: BackboneExecutionContext,
  mergeVariableName?: string,
): Record<string, any> {
  let variables: Record<string, any> = Object.assign(Object.create(null), mergeArgs);
  if (mergeVariableName) {
    const keys = Object.keys(mergeArgs);
    if (keys.length === 1 && keys[0] !== mergeVariableName) {
      variables = Object.create(null);
      variables[mergeVariableName] = mergeArgs[keys[0]!];
    }
  }
  if (!clientVariableNames?.length) {
    return variables;
  }
  for (const name of clientVariableNames) {
    ensureVariableValue(ctx.variableValues, name, ctx.variableDefaults);
    if (!shouldForwardRawHopVariable(ctx, name)) {
      continue;
    }
    // `!== undefined` skips Yoga own-prop ghosts (no need to delete them).
    if (
      Object.prototype.hasOwnProperty.call(ctx.variableValues, name) &&
      ctx.variableValues[name] !== undefined
    ) {
      const wire = ctx.wireVariableValues;
      variables[name] =
        wire != null && Object.prototype.hasOwnProperty.call(wire, name) && wire[name] !== undefined
          ? wire[name]
          : ctx.variableValues[name];
    }
  }
  return variables;
}

/**
 * Multi-type BatchFetch - one prebuilt merge-field document with inline
 * fragments for every alias, one subgraph HTTP round-trip, then slice the
 * result array by key ranges. Nested alias selections fall back to parallel
 * Fetches (gateway `batch` executor still collapses same-tick merge fields).
 */
/** Reject `__proto__` / `constructor` / `prototype` segments (CodeQL / pollution). */
function isSafePathSegment(seg: string): boolean {
  return seg !== '__proto__' && seg !== 'constructor' && seg !== 'prototype';
}

function deepGetPath(obj: any, path: string): any {
  // Same dot/bracket segments as plan-time valueKeyField / result path parsing.
  const parts = parseResolveToResultSegments(path);
  let cur: any = obj;
  for (const seg of parts) {
    if (cur == null || !isSafePathSegment(seg)) {
      return undefined;
    }
    // Numeric segments index arrays; otherwise property access.
    if (Array.isArray(cur) && /^\d+$/.test(seg)) {
      cur = cur[Number(seg)];
    } else {
      cur = cur[seg];
    }
  }
  return cur;
}

/** Clone plain args without JSON round-trip (preserves BigInt / Date / custom scalars). */
function clonePlainBatchArgs(value: any): any {
  if (value == null || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map(clonePlainBatchArgs);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    return value;
  }
  const out: { [k: string]: any } = Object.create(null);
  for (const key of Object.keys(value as object)) {
    out[key] = clonePlainBatchArgs((value as { [k: string]: any })[key]);
  }
  return out;
}

/** Stable group key for evaluated extra args without requiring lossless JSON. */
function stableBatchArgsIdentity(value: unknown): string {
  return JSON.stringify(value, (_key, v) => {
    if (typeof v === 'bigint') {
      return `\0bigint:${v}`;
    }
    if (v instanceof Date) {
      return `\0date:${v.toISOString()}`;
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const record = v as Record<string, unknown>;
      const sorted: Record<string, unknown> = Object.create(null);
      for (const k of Object.keys(record).sort()) {
        sorted[k] = record[k];
      }
      return sorted;
    }
    return v;
  });
}

/**
 * Like harvestEmbeddedErrors, but always repaths GraphQLError leaves to the
 * mapped parent path (batch packed paths from the first parent are wrong for
 * later parents / shared keys).
 */
function harvestBatchResolveToErrors(
  value: any,
  path: ReadonlyArray<string | number>,
  errors: Error[],
  seen: WeakSet<object> = new WeakSet(),
): any {
  if (value == null) {
    return value;
  }
  if (value instanceof Error) {
    if (value instanceof GraphQLError) {
      errors.push(relocatedError(value, path as Array<string | number>));
    } else {
      errors.push(
        new GraphQLError(value.message, {
          originalError: value,
          path: path as ReadonlyArray<string | number>,
        }),
      );
    }
    return null;
  }
  if (typeof value === 'object') {
    // Stack-only cycle guard: shared records at different response positions
    // must each harvest their own errors (e.g. `[shared, shared]`).
    if (seen.has(value)) {
      return value;
    }
    seen.add(value);
  }
  try {
    if (Array.isArray(value)) {
      let out: any[] | null = null;
      for (let i = 0; i < value.length; i++) {
        const next = harvestBatchResolveToErrors(
          value[i],
          [...path, i] as Array<string | number>,
          errors,
          seen,
        );
        if (next !== value[i]) {
          if (!out) {
            out = value.slice();
          }
          out[i] = next;
        }
      }
      return out ?? value;
    }
    if (typeof value === 'object') {
      const proto = Object.getPrototypeOf(value);
      if (proto !== Object.prototype && proto !== null) {
        return value;
      }
      let out: Record<string, any> | null = null;
      for (const key of Object.keys(value as object)) {
        const next = harvestBatchResolveToErrors(
          value[key],
          [...path, key] as Array<string | number>,
          errors,
          seen,
        );
        if (next !== value[key]) {
          if (!out) {
            out = Object.assign(Object.create(null), value) as Record<string, any>;
          }
          out[key] = next;
        }
      }
      return out ?? value;
    }
    return value;
  } finally {
    if (typeof value === 'object' && value != null) {
      seen.delete(value);
    }
  }
}

function isPlainOrNullProtoObject(value: unknown): value is Record<string, any> {
  if (value == null || typeof value !== 'object') {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  // Accept `{}` and `Object.create(null)` intermediates so nested sibling
  // writes (`filter.country` then `filter.language`) keep prior keys.
  return proto === Object.prototype || proto === null;
}

/** dset parity: integer-string segments create / keep array intermediates. */
function isIntegerPathSegment(seg: string): boolean {
  return /^(?:0|[1-9]\d*)$/.test(seg);
}

function deepSetPath(obj: Record<string, any>, path: string, value: any): void {
  const parts = path.split('.');
  // Inline dangerous-key checks at every write so CodeQL js/prototype-pollution-utility
  // sees the guard (helper-only early returns are often missed by the query).
  let cur: any = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]!;
    if (seg === '__proto__' || seg === 'constructor' || seg === 'prototype') {
      return;
    }
    const nextSeg = parts[i + 1]!;
    const next = cur[seg];
    // Integer next → prefer array (dset list parity), but keep an existing
    // plain object so mixed named+integer destinations (`payload.01` then
    // `payload.0`) do not drop earlier keys. Named next → plain object; if an
    // array is already there, promote indices into an object so named keys
    // survive JSON serialization.
    if (isIntegerPathSegment(nextSeg)) {
      if (Array.isArray(next) || isPlainOrNullProtoObject(next)) {
        // keep
      } else {
        cur[seg] = [];
      }
    } else if (isPlainOrNullProtoObject(next)) {
      // keep
    } else if (Array.isArray(next)) {
      const promoted: Record<string, any> = Object.create(null);
      for (let j = 0; j < next.length; j++) {
        if (Object.prototype.hasOwnProperty.call(next, j) && next[j] !== undefined) {
          promoted[String(j)] = next[j];
        }
      }
      cur[seg] = promoted;
    } else {
      cur[seg] = Object.create(null);
    }
    cur = cur[seg];
  }
  const last = parts[parts.length - 1]!;
  if (last === '__proto__' || last === 'constructor' || last === 'prototype') {
    return;
  }
  cur[last] = value;
}

/**
 * `@resolveTo` keysArg/keyField batch: one subgraph root-field call for all
 * parents, then write `responseKey` (optional valueKeyField / resultPath).
 */
function executeResolveToBatchFetch(
  node: Extract<StitchPlanNode, { kind: 'BatchFetch' }>,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  const batch = node.resolveToBatch!;
  const {
    responseKey,
    keyField,
    keysArg,
    valueKeyField,
    listReturnType,
    resultPath,
    rootField: sourceField,
    operation: sourceOperation,
    additionalArgTemplates,
    parentTypeName,
  } = batch;
  const declaringTypeName = parentTypeName ?? node.aliases[0]?.entityTypeName;
  const declaringType = declaringTypeName ? ctx.schema.getType(declaringTypeName) : undefined;
  // One entry per unique parent; keep every gateway path so errors fan out
  // when the same object appears at multiple list indices (parity with resolveToWrite).
  const parentsWithPaths: Array<{
    parent: Record<string, any>;
    gatewayPaths: Array<Array<string | number>>;
  }> = [];
  const byParent = new Map<Record<string, any>, number>();
  for (const alias of node.aliases) {
    for (const path of alias.flattenPaths) {
      for (const { entity: p, gatewayPath } of collectEntitiesAtPathWithPaths(ctx.data, path)) {
        if (p == null || typeof p !== 'object') {
          continue;
        }
        // entityTypeName is the declaring parent type for resolveToBatch.
        const aliasParentType = ctx.schema.getType(alias.entityTypeName);
        if (
          aliasParentType &&
          (isObjectType(aliasParentType) || isInterfaceType(aliasParentType)) &&
          !parentMatchesIslandType(p, aliasParentType, ctx.schema)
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
  }
  if (!parentsWithPaths.length) {
    return;
  }

  const assignResolveToField = (parent: Record<string, any>, fieldValue: any) => {
    const apply = (obj: Record<string, any>) => {
      // Same dual-write merge as resolveToWrite: overlapping interface hops can
      // both write author { id } / author { name }; replace still wins for null.
      if (
        fieldValue != null &&
        isPlanResolvedField(obj, responseKey) &&
        Object.prototype.hasOwnProperty.call(obj, responseKey) &&
        obj[responseKey] != null
      ) {
        obj[responseKey] = mergeRootValues(obj[responseKey], fieldValue);
      } else {
        obj[responseKey] = fieldValue;
      }
      markPlanResolvedField(obj, responseKey);
    };
    apply(parent);
    const forksMap = ctx.entityForks;
    if (!forksMap) {
      return;
    }
    const seenForks = new Set<Record<string, any>>([parent]);
    const queue = [...(forksMap.get(parent) ?? [])];
    while (queue.length) {
      const fork = queue.shift()!;
      if (seenForks.has(fork)) {
        continue;
      }
      seenForks.add(fork);
      apply(fork);
      const next = forksMap.get(fork);
      if (next?.length) {
        queue.push(...next);
      }
    }
  };

  const clientFieldNode = batch.clientFieldNode;
  const templates = additionalArgTemplates ?? {};
  const templateEntries = Object.entries(templates);
  const templatesNeedFieldArgs = templateEntries.some(([, expr]) =>
    getInterpolationKeys(expr).some(
      key =>
        key === 'args' ||
        key.startsWith('args.') ||
        key.startsWith('args[') ||
        key.startsWith('args#'),
    ),
  );
  let fieldArgs: Record<string, any> = {};
  let gatewayFieldType: GraphQLOutputType | undefined;
  if (declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))) {
    const gf = declaringType.getFields()[clientFieldNode?.name.value ?? responseKey];
    gatewayFieldType = gf?.type;
  }
  if (clientFieldNode && templatesNeedFieldArgs) {
    let gatewayField: { type: any; args?: any } | undefined;
    if (declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))) {
      gatewayField = declaringType.getFields()[clientFieldNode.name.value];
    }
    if (gatewayField) {
      ensureUsedVariableValues(
        batch.usedVariableNames ??
          (clientFieldNode ? [...collectUsedVariableNames(clientFieldNode)] : []),
        ctx.variableValues,
        ctx.variableDefaults,
      );
      fieldArgs = getArgumentValues(
        gatewayField as any,
        clientFieldNode,
        asGetArgumentValuesVariables(ctx.variableValues),
      );
    }
  }

  type BatchArgGroup = {
    extraArgs: Record<string, any>;
    keys: any[];
    identityToIndex: Map<string, number>;
    /** Parent indices into parentsWithPaths that share these extra args. */
    parentIndices: number[];
    /** Parallel to parentIndices: packed-key index, or -1 for null keys. */
    parentKeyIndex: number[];
  };
  const groups: BatchArgGroup[] = [];
  const groupByExtraArgs = new Map<string, BatchArgGroup>();

  for (let i = 0; i < parentsWithPaths.length; i++) {
    const { parent, gatewayPaths } = parentsWithPaths[i]!;
    // Root parents are the empty ctx.data bag; read keys / `{root…}` from
    // rootValue only (never ctx.data — sibling mutation results live there).
    const isRootParent = parent === ctx.data && gatewayPaths.every(p => p.length === 0);
    const keySource: Record<string, any> = isRootParent
      ? ctx.rootValue != null && typeof ctx.rootValue === 'object'
        ? (ctx.rootValue as Record<string, any>)
        : Object.create(null)
      : parent;
    const extraArgs: Record<string, any> = {};
    if (templateEntries.length) {
      const gatewayParentType =
        declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))
          ? declaringType
          : getDefinedRootType(ctx.schema, ctx.operation.operation);
      const primaryPath = gatewayPaths[0] ?? [];
      const infoPath = responsePathFromSegments(
        [...primaryPath, responseKey],
        gatewayParentType.name,
      );
      const clientFieldName = clientFieldNode?.name.value ?? responseKey;
      // Same resolverData shape as resolveToWrite (no infoStub).
      const info = {
        schema: ctx.schema,
        parentType: gatewayParentType,
        fieldName: clientFieldName,
        fieldNodes: clientFieldNode ? [clientFieldNode] : [sourceField],
        fragments: ctx.fragments,
        operation: ctx.operation,
        variableValues: ctx.variableValues,
        path: infoPath ?? {
          typename: gatewayParentType.name,
          key: responseKey,
          prev: undefined,
        },
        rootValue: ctx.rootValue,
      };
      const resolverData = {
        root: keySource,
        args: fieldArgs,
        context: ctx.contextValue,
        info: {
          ...info,
          returnType: gatewayFieldType,
        },
        env: typeof process !== 'undefined' ? process.env : {},
      };
      for (const [argPath, template] of templateEntries) {
        deepSetPath(extraArgs, argPath, stringInterpolator.parse(template, resolverData));
      }
    }
    const groupIdentity = stableBatchArgsIdentity(extraArgs);
    let group = groupByExtraArgs.get(groupIdentity);
    if (!group) {
      group = {
        extraArgs,
        keys: [],
        identityToIndex: new Map(),
        parentIndices: [],
        parentKeyIndex: [],
      };
      groupByExtraArgs.set(groupIdentity, group);
      groups.push(group);
    }
    group.parentIndices.push(i);
    const key = deepGetPath(keySource, keyField);
    if (key == null) {
      group.parentKeyIndex.push(-1);
      // Classic batchDelegate: null/undefined join key resolves to null (not []).
      assignResolveToField(parent, null);
      if (parent === ctx.data) {
        maybeAbortMutationAfterNullifiedRoot(
          ctx,
          responseKey,
          batch.clientFieldNode?.name.value ?? responseKey,
        );
      }
      continue;
    }
    const identity = stableBatchArgsIdentity(key);
    let idx = group.identityToIndex.get(identity);
    if (idx == null) {
      idx = group.keys.length;
      group.identityToIndex.set(identity, idx);
      group.keys.push(key);
    }
    group.parentKeyIndex.push(idx);
  }

  const activeGroups = groups.filter(g => g.keys.length > 0);
  if (!activeGroups.length) {
    return;
  }

  const runGroup = (group: BatchArgGroup): MaybePromise<void> => {
    const { keys, parentIndices, parentKeyIndex, extraArgs } = group;
    // Clone so nested keysArg writes cannot mutate the group's shared extraArgs.
    // Avoid JSON round-trip so BigInt / Date / custom scalar values survive.
    const args: Record<string, any> = Object.keys(extraArgs).length
      ? (clonePlainBatchArgs(extraArgs) as Record<string, any>)
      : {};
    deepSetPath(args, keysArg, keys);

    const firstParentIdx = parentIndices[0]!;
    const firstPrimaryPath = parentsWithPaths[firstParentIdx]!.gatewayPaths[0] ?? [];
    const infoPath = responsePathFromSegments([...firstPrimaryPath, responseKey]);
    const info = {
      schema: ctx.schema,
      parentType: getDefinedRootType(ctx.schema, ctx.operation.operation),
      fieldName: sourceField.name.value,
      fieldNodes: [sourceField],
      fragments: ctx.fragments,
      operation: ctx.operation,
      variableValues: ctx.variableValues,
      path: infoPath ?? { typename: undefined, key: responseKey, prev: undefined },
      rootValue: ctx.rootValue,
    };

    const clientFieldName = batch.clientFieldNode?.name.value ?? responseKey;
    const maybeAbortIfRootNull = (parent: Record<string, any>, written: any) => {
      if (parent === ctx.data && written == null) {
        maybeAbortMutationAfterNullifiedRoot(ctx, responseKey, clientFieldName);
      }
    };

    const writeErrorToGroupParents = (value: unknown) => {
      for (let m = 0; m < parentIndices.length; m++) {
        if (parentKeyIndex[m]! < 0) {
          continue;
        }
        const { parent, gatewayPaths } = parentsWithPaths[parentIndices[m]!]!;
        const gqlErr = errorFromFetchThrow(value, node.subschema, responseKey, sourceField);
        for (const gatewayPath of gatewayPaths) {
          ctx.errors.push(
            new GraphQLError(gqlErr.message, {
              originalError: gqlErr.originalError ?? (value instanceof Error ? value : undefined),
              nodes: gqlErr.nodes,
              source: gqlErr.source,
              positions: gqlErr.positions,
              path: [...gatewayPath, responseKey],
              extensions: gqlErr.extensions,
            }),
          );
        }
        assignResolveToField(parent, null);
        maybeAbortIfRootNull(parent, null);
      }
    };

    const gatewayFieldType =
      declaringType && (isObjectType(declaringType) || isInterfaceType(declaringType))
        ? declaringType.getFields()[clientFieldName]?.type
        : undefined;

    const mapResultsToParents = (raw: any) => {
      // Delegation already handles generated overlap aliases; a second unwrap
      // can rename client `_nullable_*` response keys (parity with resolveToWrite).
      let payload = raw;
      if (resultPath) {
        // Same extraction as per-parent resolveToWrite, then list-wrap for key map.
        if (Array.isArray(payload)) {
          payload = payload.map(item => extractResolveToResult(item, resultPath));
        } else {
          payload = extractResolveToResult(payload, resultPath);
        }
      }
      if (payload instanceof Error || isGraphQLErrorLike(payload)) {
        writeErrorToGroupParents(payload);
        return;
      }
      if (
        Array.isArray(payload) &&
        payload.some(item => item instanceof Error || isGraphQLErrorLike(item))
      ) {
        // A resultPath extraction error on the sole payload should null every parent.
        const errItem = payload.find(item => item instanceof Error || isGraphQLErrorLike(item));
        if (errItem && payload.length === 1) {
          writeErrorToGroupParents(errItem);
          return;
        }
      }
      const items = Array.isArray(payload) ? payload : payload == null ? [] : [payload];
      let perKey: any[];
      if (valueKeyField) {
        const matchesByKey = new Map<any, any[]>();
        for (const item of items) {
          if (item instanceof Error || isGraphQLErrorLike(item)) {
            // No valueKeyField to attribute to one parent; record once unpathed.
            const gqlErr = errorFromFetchThrow(item, node.subschema, responseKey, sourceField);
            ctx.errors.push(
              new GraphQLError(gqlErr.message, {
                originalError: gqlErr.originalError ?? (item instanceof Error ? item : undefined),
                nodes: gqlErr.nodes,
                source: gqlErr.source,
                positions: gqlErr.positions,
                path: gqlErr.path,
                extensions: gqlErr.extensions,
              }),
            );
            continue;
          }
          if (item == null) {
            continue;
          }
          const resultKey = deepGetPath(item, valueKeyField);
          if (resultKey == null) {
            continue;
          }
          const bucket = matchesByKey.get(resultKey);
          if (bucket) {
            bucket.push(item);
          } else {
            matchesByKey.set(resultKey, [item]);
          }
        }
        perKey = keys.map(key => {
          const matches = matchesByKey.get(key);
          if (listReturnType) {
            return matches ?? [];
          }
          return matches?.[0] ?? null;
        });
      } else if (Array.isArray(payload) && payload.length !== keys.length) {
        // Deduped keys expect one positional entry each; a shorter/longer remote
        // list would silently shift later parents onto the wrong values.
        const mismatch = new GraphQLError(
          `Batch @resolveTo field "${responseKey}" returned ${payload.length} items for ${keys.length} keys`,
          { path: [responseKey] },
        );
        perKey = keys.map(() => mismatch);
      } else {
        // Index-aligned batch (DataLoader / argsFromKeys parity).
        perKey = keys.map((_, i) => items[i] ?? null);
      }
      for (let m = 0; m < parentIndices.length; m++) {
        const ki = parentKeyIndex[m]!;
        if (ki < 0) {
          continue;
        }
        const value = perKey[ki];
        const { parent, gatewayPaths } = parentsWithPaths[parentIndices[m]!]!;
        const primaryErrPath = [...(gatewayPaths[0] ?? []), responseKey];
        if (value instanceof Error || isGraphQLErrorLike(value)) {
          const gqlErr = errorFromFetchThrow(value, node.subschema, responseKey, sourceField);
          for (const gatewayPath of gatewayPaths) {
            ctx.errors.push(
              new GraphQLError(gqlErr.message, {
                originalError: gqlErr.originalError ?? (value instanceof Error ? value : undefined),
                nodes: gqlErr.nodes,
                source: gqlErr.source,
                positions: gqlErr.positions,
                path: [...gatewayPath, responseKey],
                extensions: gqlErr.extensions,
              }),
            );
          }
          // Errors write null (not []) so non-null list fields still propagate.
          assignResolveToField(parent, null);
          maybeAbortIfRootNull(parent, null);
          continue;
        }
        const harvested = harvestBatchResolveToErrors(value, primaryErrPath, ctx.errors);
        const written = prepareResolveToWriteValue(
          harvested,
          gatewayFieldType,
          node.subschema,
          ctx.schema,
        );
        assignResolveToField(parent, written);
        maybeAbortIfRootNull(parent, written);
      }
    };

    const hopOperation = sourceOperation ?? OperationTypeNode.QUERY;
    const hopReturnType = resolveToHopReturnType(
      node.subschema,
      hopOperation,
      sourceField.name.value,
    );
    return handleMaybePromise(
      () =>
        delegateToSchema({
          schema: node.subschema,
          operation: hopOperation,
          fieldName: sourceField.name.value,
          args,
          selectionSet: sourceField.selectionSet,
          context: ctx.contextValue,
          info: info as any,
          returnType: hopReturnType,
          skipTypeMerging: true,
        }),
      value => {
        if (value instanceof Error || isGraphQLErrorLike(value)) {
          writeErrorToGroupParents(value);
          return;
        }
        mapResultsToParents(value);
      },
      err => {
        writeErrorToGroupParents(err);
      },
    );
  };

  if (activeGroups.length === 1) {
    return runGroup(activeGroups[0]!);
  }
  const settled = activeGroups.map(runGroup);
  if (settled.some(isPromise)) {
    return Promise.all(settled.map(r => (isPromise(r) ? r : Promise.resolve(r)))).then(
      () => undefined,
    );
  }
}

function executeBatchFetchNode(
  node: Extract<StitchPlanNode, { kind: 'BatchFetch' }>,
  ctx: BackboneExecutionContext,
): MaybePromise<void> {
  if (node.resolveToBatch) {
    if (!evaluateRunIf(node.runIf, ctx.variableValues, ctx.variableDefaults)) {
      return;
    }
    return executeResolveToBatchFetch(node, ctx);
  }
  if (!node.aliases.length) {
    return;
  }
  const activeAliases = node.aliases.filter(a =>
    evaluateRunIf(a.runIf ?? node.runIf, ctx.variableValues, ctx.variableDefaults),
  );
  if (!activeAliases.length) {
    return;
  }

  // Prefer one concatenated merge-field HTTP when the plan attached a document
  // and the raw path is safe:
  // - leaf-only aliases (scalars / @include/@skip), or
  // - mixed entity types (optimizations: User.reviews + Product.reviews → one
  //   hop; each `_entities` result matches one type inline fragment).
  // Same-type nested multi-alias BatchFetch stays on parallel Fetch: the
  // prebuilt doc unions same-type inline fragments for every key, which
  // mis-merges deep many-plans trees (n1.n0.n4.n5.f6). Gateway `batch`
  // still collapses same-tick Fetches.
  const allLeafOnly = activeAliases.every(a => isLeafOnlySelection(a.selectionSet));
  const mixedEntityTypes = activeAliases.some(
    a => a.entityTypeName !== activeAliases[0]!.entityTypeName,
  );
  // Raw document unions every alias's selection; runIf only filters which
  // aliases contribute keys. Partial activity must use parallel Fetch so an
  // inactive same-type alias is not selected (and cannot append errors).
  if (
    node.document &&
    activeAliases.length === node.aliases.length &&
    (allLeafOnly || mixedEntityTypes)
  ) {
    const prepared: BatchAliasPrep[] = [];
    const allKeys: any[] = [];
    let canRawBatch = true;
    let mergeEntry: ReturnType<typeof getBatchedMergeEntry> = null;

    for (let i = 0; i < activeAliases.length; i++) {
      const a = activeAliases[i]!;
      let parents = collectAliasParents(ctx, a.entityTypeName, a.flattenPaths);
      if (entityReuseAllowed(ctx) && parents.length) {
        parents = parents.filter(
          p => !tryReuseEntityIntoParent(ctx, node.subschema, a.entityTypeName, p, a.selectionSet),
        );
      }
      if (!parents.length) {
        prepared.push({
          alias: a.alias,
          entityTypeName: a.entityTypeName,
          parents: [],
          parentKeyIndex: [],
          keyOffset: allKeys.length,
          keyCount: 0,
        });
        continue;
      }
      const projected = projectRepresentations(parents, node.subschema, a.entityTypeName);
      if (!projected) {
        canRawBatch = false;
        break;
      }
      const nextEntry = getBatchedMergeEntry(node.subschema, a.entityTypeName);
      if (!nextEntry) {
        canRawBatch = false;
        break;
      }
      // Raw BatchFetch applies one valuesFromResults to the combined payload.
      // Mixed callbacks across aliases would reorder/reshape the wrong slice.
      if (mergeEntry != null && mergeEntry.valuesFromResults !== nextEntry.valuesFromResults) {
        canRawBatch = false;
        break;
      }
      mergeEntry = nextEntry;
      const keyOffset = allKeys.length;
      for (const key of projected.keys) {
        allKeys.push(key);
      }
      prepared.push({
        alias: a.alias,
        entityTypeName: a.entityTypeName,
        parents,
        parentKeyIndex: projected.parentKeyIndex,
        keyOffset,
        keyCount: projected.keys.length,
      });
    }

    if (canRawBatch && mergeEntry) {
      if (!allKeys.length) {
        return;
      }
      const fieldName = mergeEntry.fieldName;
      const variables = bindMergeHopVariables(
        mergeEntry.argsFromKeys(allKeys),
        node.variableNames,
        ctx,
        node.mergeVariableName,
      );
      const executor = getSubschemaExecutor(node.subschema);
      return handleMaybePromise(
        () =>
          executor({
            document: node.document!,
            variables,
            context: ctx.contextValue,
            rootValue: node.subschema.rootValue ?? ctx.rootValue,
            operationType: OperationTypeNode.QUERY,
            signal: ctx.signal,
            subgraphName: node.subschema.name,
          } satisfies ExecutionRequest) as MaybePromise<ExecutionResult>,
        (result: ExecutionResult) => {
          if (result.errors?.length) {
            ctx.errors.push(...result.errors);
          }
          let entities = result.data?.[fieldName];
          if (mergeEntry.valuesFromResults != null && entities != null) {
            entities = mergeEntry.valuesFromResults(entities, allKeys);
          }
          if (!Array.isArray(entities)) {
            return;
          }
          for (const prep of prepared) {
            if (!prep.keyCount) {
              continue;
            }
            for (let i = 0; i < prep.parents.length; i++) {
              const ki = prep.parentKeyIndex[i]!;
              if (ki < 0) {
                continue;
              }
              const entity = entities[prep.keyOffset + ki];
              if (entity instanceof Error) {
                ctx.errors.push(entity);
                continue;
              }
              if (entity == null || typeof entity !== 'object') {
                markNullEntityKeys(
                  prep.parents[i]!,
                  node.subschema,
                  prep.entityTypeName,
                  ctx.schema.extensions?.stitchingInfo as StitchingInfo | undefined,
                  // Alias selection may differ; stamp from type keys only.
                );
                continue;
              }
              mergeEntityIntoParent(
                prep.parents[i]!,
                entity as Record<string, any>,
                ctx.schema,
                node.subschema,
                ctx,
              );
              rememberEntityForReuse(ctx, node.subschema, prep.entityTypeName, prep.parents[i]!);
            }
          }
        },
        err => {
          ctx.errors.push(
            errorFromFetchThrow(err, node.subschema, node.aliases[0]?.alias ?? fieldName),
          );
        },
      );
    }
  }

  // Nested / abstract aliases: parallel Fetch (gateway batch executor merges
  // same-tick merge fields when `batch` is enabled).
  const jobs = activeAliases.map(a =>
    executeFetchNode(
      {
        kind: 'Fetch',
        subschema: node.subschema,
        entityTypeName: a.entityTypeName,
        selectionSet: a.selectionSet,
        flattenPaths: a.flattenPaths,
        runIf: a.runIf,
      },
      ctx,
    ),
  );
  return awaitMaybePromises(jobs);
}

/**
 * Build the dual variable bags for execute:
 * - `wire`: client/source values for raw subgraph hops (enum names, uploads)
 * - `coerced`: runtime values for Island / local `getArgumentValues`
 *
 * Does not mutate `request.variables` (Arda pass-through identity).
 */
/**
 * Dual wire/coerced bags for execute and projection. Request identity is
 * unchanged — callers pass `request` through and read bags from the result.
 */
export function buildDualVariableBags(
  schema: GraphQLSchema,
  operation: { variableDefinitions?: readonly VariableDefinitionNode[] | null },
  request: ExecutionRequest,
):
  | { ok: true; wire: Record<string, any>; coerced: Record<string, any> }
  | { ok: false; errors: GraphQLError[] } {
  const requestVariables: Record<string, any> = { ...(request.variables ?? {}) };
  const wireAttached = (request as any)[WIRE_VARIABLE_VALUES] as Record<string, any> | undefined;

  // Root-proxy attaches explicit wire and leaves `request.variables` as the
  // graphql-js coerced bag. Keep that coerced map — re-coercing from
  // serialize-back wire breaks GQL16 asymmetric custom scalars (serialize
  // output is not always a valid parseValue input).
  if (wireAttached != null) {
    return {
      ok: true,
      wire: { ...wireAttached },
      coerced: requestVariables,
    };
  }

  // Direct executor: `request.variables` is client/wire JSON — coerce once for
  // Island / local getArgumentValues; hops still use the wire copy.
  const wire: Record<string, any> = { ...requestVariables };
  const varDefs = operation.variableDefinitions ?? [];
  if (!varDefs.length) {
    return { ok: true, wire, coerced: { ...requestVariables } };
  }

  const coercedResult = coerceVariableValues(schema, varDefs, wire, { maxErrors: 50 });
  if (coercedResult.errors != null) {
    return { ok: false, errors: [...coercedResult.errors] };
  }
  // graphql 16: `{ coerced }`; graphql 17: `{ variableValues: { coerced, sources } }`
  const coercedAny = coercedResult as {
    coerced?: Record<string, unknown>;
    variableValues?: { coerced: Record<string, unknown> };
  };
  const coerced = {
    ...((coercedAny.variableValues != null
      ? coercedAny.variableValues.coerced
      : coercedAny.coerced) as Record<string, any>),
  };
  return { ok: true, wire, coerced };
}

export function executeStitchPlan(
  schema: GraphQLSchema,
  plan: StitchPlan,
  request: ExecutionRequest,
): MaybePromise<ExecutionResult> {
  // Live coerced map for Island / local getArgumentValues; wire bag for raw hops.
  // Defaults / Yoga `undefined` ghosts are still handled on first read via
  // `ensureVariableValue` (Condition / runIf / hop binds / Island args).
  const bags = buildDualVariableBags(schema, plan.operation, request);
  if (bags.ok === false) {
    const result: ExecutionResult = { data: null, errors: bags.errors };
    // Handoff an empty coerced bag so executor projection does not rebuild
    // bags / re-parseValue valid scalars that already ran during this coerce.
    Object.defineProperty(result, COERCED_VARIABLE_VALUES, {
      value: {},
      enumerable: false,
      configurable: true,
      writable: true,
    });
    return result;
  }
  const variableValues: Record<string, any> = bags.coerced;
  const wireVariableValues: Record<string, any> = bags.wire;
  // Wire bag is built only from client-supplied names (GQL17 sources with own
  // `value`, including null; direct executor = request.variables). Keys are the
  // supplied set — no separate Symbol/WeakMap.
  const suppliedVariableNames = new Set<string>();
  for (const name of Object.keys(wireVariableValues)) {
    if (wireVariableValues[name] !== undefined) {
      suppliedVariableNames.add(name);
    }
  }

  const contextValue =
    request.context != null && typeof request.context === 'object'
      ? request.context
      : Object.create(null);
  // Let root proxying / defaultMergedResolver know Island resolvers must use
  // originals while the plan runs (WeakMap — no Symbol on caller context).
  setBackboneStatus(contextValue, BackboneStatus.EXECUTING);

  const ctx: BackboneExecutionContext = {
    schema,
    document: request.document,
    operation: plan.operation,
    fragments: plan.fragments,
    variableValues,
    wireVariableValues,
    suppliedVariableNames,
    variableDefaults: plan.variableDefaults,
    contextValue,
    rootValue: request.rootValue,
    signal: request.signal,
    data: {},
    errors: [],
    infoStub: {},
    entityByRepHash: new Map(),
    planRoot: plan.root,
  };

  return handleMaybePromise(
    () => executeDataflowPlan(plan.root, ctx, plan.schedule),
    () => finalizeRootResult(ctx),
    undefined,
    () => {
      // Transition even when the plan rejects so later field wrappers do not
      // take the in-progress Island path on a dead execution.
      setBackboneStatus(contextValue, BackboneStatus.HYDRATED);
    },
  );
}
