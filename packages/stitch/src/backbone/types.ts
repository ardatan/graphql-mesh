import type {
  DocumentNode,
  FieldNode,
  FragmentDefinitionNode,
  GraphQLObjectType,
  GraphQLOutputType,
  GraphQLSchema,
  OperationDefinitionNode,
  OperationTypeNode,
  SelectionSetNode,
} from 'graphql';
import type { StitchingInfo, Subschema } from '@graphql-tools/delegate';

export type PathSegment = string | number;

/**
 * One variable predicate inside a `runIf` AND-group.
 */
export interface StitchRunIfClause {
  variable: string;
  /** Required boolean value of `variable` for this clause to hold. */
  equals: boolean;
}

/**
 * Hop `runIf` in DNF: OR of AND-groups. Missing/`undefined` means always run.
 * Example: `[[{a,true},{b,false}],[{c,true}]]` ⇒ `(a && !b) || c`.
 * DNF of AND-groups for Fetch/BatchFetch `runIf` (`||` / `&&`).
 */
export type StitchRunIf = StitchRunIfClause[][];

/**
 * One hop inside a multi-type BatchFetch. The batched document uses a single
 * merge field (from MergedTypeConfig.fieldName) with inline fragments when
 * needed; `alias` is only a stable id for plan dumps / debugging (results are
 * sliced by key ranges).
 */
/**
 * Plan-time GraphQL named-type kind for hop parent / entity types so execute
 * does not re-run `isObjectType` / `isInterfaceType` / `isUnionType` on every
 * hop. Stamped by `buildStitchPlan`.
 */
export type StitchCompositeTypeKind = 'OBJECT' | 'INTERFACE' | 'UNION';

export interface StitchBatchAlias {
  /** Stable id for this hop (`_e0`, ...) - not a response field alias. */
  alias: string;
  entityTypeName: string;
  /** Plan-time kind of {@link entityTypeName}. */
  entityTypeKind?: StitchCompositeTypeKind;
  /** Concrete `__typename`s for interface entity aliases (unions omit). */
  possibleEntityTypenames?: readonly string[];
  /** Subgraph-local selection (foreign fields stripped at plan time). */
  selectionSet: SelectionSetNode;
  flattenPaths: PathSegment[][];
  /** Shared merge-arg variable name from argsFromKeys (e.g. `reps`). */
  representationsVariable?: string;
  /** Per-alias `@skip`/`@include` gate; off aliases send no representations. */
  runIf?: StitchRunIf;
  /** Federation `@fromContext` args for this alias's entity selection. */
  contextArguments?: StitchContextArgument[];
  /**
   * Completion IDs this alias owns when a same-type multi-path Fetch was
   * folded into the batch. Re-expand must restore the full set (not map
   * node-level `completesIds` by alias index).
   */
  completesIds?: string[];
}

/**
 * Operation-level stitch plan node tree.
 *
 * `Sequence` / `Parallel` are planner intermediate shape only. The final plan
 * returned from `buildStitchPlan` collapses them to a flat `Parallel` bag (or
 * a single hop); execute schedules solely from `dependsOn` / `completesIds`.
 */
export type StitchContextPathSegment =
  | {
      Key: string;
      /**
       * Concrete response key to read when a context bridge was injected under
       * an alias (`__mesh_ctx_currency_2`). Omit to use `Key` / bare bridge
       * fallback.
       */
      ResponseKey?: string;
    }
  | { TypenameEquals: string[] }
  | { Alternatives: StitchContextPathSegment[][] };

/**
 * How to fill one `@fromContext` argument on an entity Fetch from an ancestor
 * in the in-flight response (Federation join `contextArguments`).
 */
export interface StitchContextArgument {
  /** Field that owns the `@fromContext` argument (e.g. `amount`). */
  fieldName: string;
  /** Subgraph argument name. */
  argName: string;
  /** Variable name in the subgraph operation (e.g. `__context_0`). */
  variableName: string;
  /** GraphQL input type string for the variable. */
  type: string;
  /** How many object parents to walk up from the entity (from a representative path). */
  parentDepth: number;
  /**
   * Types that provide this context (`@context` providers). Execute walks
   * ancestors per entity to the nearest provider so coalesced multi-path
   * Fetches still resolve the correct depth.
   */
  providerTypeNames: string[];
  /** Selection from that ancestor (`Key` / `TypenameEquals` / `Alternatives`). */
  selectionPath: StitchContextPathSegment[];
  /**
   * Concrete / inline-fragment type this rewrite was collected under.
   */
  typeCondition?: string;
}

export type StitchPlanNode =
  | { kind: 'Sequence'; nodes: StitchPlanNode[] }
  | { kind: 'Parallel'; nodes: StitchPlanNode[] }
  | {
      kind: 'Fetch';
      /** Stable id for dataflow execute. */
      id?: string;
      /**
       * When same-type multi-path Fetches were collapsed, all original ids
       * that this hop satisfies for downstream dependsOn.
       */
      completesIds?: string[];
      /** Fetch/BatchFetch ids that must complete first. */
      dependsOn?: string[];
      /** Target subschema for this hop. */
      subschema: Subschema;
      /** Root field hops write into `data[responseKey]`. */
      rootField?: FieldNode;
      /**
       * Plan-time: gateway root field output type (wrappers preserved) so
       * execute does not re-`getFields()` for typename stamp / entity seed.
       */
      rootFieldType?: GraphQLOutputType;
      /**
       * Declaring parent type for `@resolveTo` / local hops (concrete or
       * interface). Used to filter parents and resolve `{args.*}` defaults.
       */
      parentTypeName?: string;
      /** Plan-time kind of {@link parentTypeName} (skip execute-time classify). */
      parentTypeKind?: StitchCompositeTypeKind;
      /**
       * Concrete (+ abstract) `__typename`s that match {@link parentTypeName}.
       * Execute filters parents by set membership — no `isTypeSubTypeOf`.
       */
      possibleParentTypenames?: readonly string[];
      /** Entity hops: type used for merge field / merge resolver. */
      entityTypeName?: string;
      /** Plan-time kind of {@link entityTypeName}. */
      entityTypeKind?: StitchCompositeTypeKind;
      /**
       * For interface entity hops: concrete `__typename`s that match.
       * Unions omit this (every parent at the path is accepted).
       */
      possibleEntityTypenames?: readonly string[];
      /** Selections to request from the target subschema. */
      selectionSet: SelectionSetNode;
      /**
       * Paths from operation root to the list/object(s) being flattened into.
       * Multi-path when the same entity selection applies at several sites.
       */
      flattenPaths?: PathSegment[][];
      /**
       * Prebuilt subgraph operation. When set, execute skips
       * prepareGatewayDocument / Transformer and calls the executor directly.
       */
      document?: DocumentNode;
      /**
       * Variable names used by {@link document} (plan-time). Execute binds
       * values by lookup — does not re-walk the document AST.
       */
      variableNames?: readonly string[];
      /**
       * Variable name for the merge field argument in {@link document}.
       * May differ from the GraphQL argument name when a client variable
       * already claimed that name.
       */
      mergeVariableName?: string;
      /**
       * When set, hop runs only if any DNF AND-group matches `variableValues`.
       * Root `@skip`/`@include` stamp runIf so the hop set stays cacheable.
       */
      runIf?: StitchRunIf;
      contextArguments?: StitchContextArgument[];
      /**
       * Hop ids whose results may already cover this entity selection.
       * Execute may copy by representation hash and skip HTTP.
       */
      reuseFrom?: string[];
      /**
       * `@resolveTo` into parent objects at `flattenPaths`: fetch a subgraph
       * root field per parent, write `responseKey` (optional `resultPath`).
       * `argsFromParent` maps subgraph arg name -> parent path (`{root.id}` /
       * `{root.account.id}` → `id` / `account.id`) for plan deps + coalesce.
       * Runtime arg values come from `sourceArgTemplates` via the Mesh string
       * interpolator (`root` / `root.*` / `args` / `context` / `env` / `info`,
       * brackets, JSON-pointer, modifiers). Dotted destinations use deepSet.
       */
      resolveToWrite?: {
        responseKey: string;
        /** Subgraph arg name -> parent property path (`{root.id}`, `{root.a.b}`). */
        argsFromParent?: Record<string, string>;
        /** Subgraph arg name -> gateway field arg path (`{args.id}`). */
        argsFromFieldArgs?: Record<string, string>;
        /**
         * Full `@resolveTo(sourceArgs:)` templates for
         * `stringInterpolator.parse` at execute (`{root}`, `{root.*}`, `{args.*}`,
         * `{context.*}`, `{env.*}`, `{info.*}`, literals, modifiers). Keys may
         * be dotted destinations (`input.id`).
         */
        sourceArgTemplates?: Record<string, string>;
        /** Gateway field node (for `{args.*}` via getArgumentValues). */
        clientFieldNode?: FieldNode;
        resultPath?: string;
        /**
         * Classic `@resolveTo(sourceSelectionSet:)` — full remote selection.
         * Kept so overlapping LocalField merges can rebuild via
         * `resolveToSourceSelection` instead of wrapping the client only.
         */
        sourceSelectionSet?: string;
        /** Classic `@resolveTo(resultType:)` inline-fragment type condition. */
        resultType?: string;
        /** Classic `@resolveTo(keyField:)` inject path (inside resultType). */
        valueKeyField?: string;
        /** Subgraph root operation (`sourceTypeName` Query/Mutation). */
        operation?: OperationTypeNode;
        /** Plan-time: gateway field named type is a leaf (LOCAL_ROOT_LEAF). */
        gatewayFieldIsLeaf?: boolean;
        /**
         * Plan-time: gateway field output type (wrappers preserved) so execute
         * does not re-`getFields()` for prepare/coerce.
         */
        gatewayFieldType?: GraphQLOutputType;
        /** Plan-time: variables referenced by {@link clientFieldNode}. */
        usedVariableNames?: readonly string[];
      };
      /** Nested hops after this Fetch completes (same dataflow barrier as Island). */
      continue?: StitchPlanNode;
    }
  | {
      kind: 'BatchFetch';
      id?: string;
      /**
       * All Fetch ids collapsed into this batch - dataflow marks every id
       * complete when the single HTTP call returns.
       */
      completesIds?: string[];
      dependsOn?: string[];
      subschema: Subschema;
      /** Multi-type / multi-selection hops -> one subgraph HTTP call. */
      aliases: StitchBatchAlias[];
      /** Prebuilt single merge-field document for one HTTP round-trip. */
      document?: DocumentNode;
      /**
       * Client variable names used by {@link document} (not the merge arg).
       * Execute binds these from `variableValues` with `argsFromKeys`.
       */
      variableNames?: readonly string[];
      /**
       * Variable name for the merge field argument in {@link document}.
       * May differ from the GraphQL argument name on collision.
       */
      mergeVariableName?: string;
      /** Hop-level gate (DNF); also checked before any alias work. */
      runIf?: StitchRunIf;
      reuseFrom?: string[];
      /** Per-batch hop context args (applied when aliases share grouping). */
      contextArguments?: StitchContextArgument[];
      /**
       * `@resolveTo` batch join (`keysArg` / `keyField`): one subgraph root
       * field call for all parents at alias flattenPaths, write `responseKey`.
       * Entity merge BatchFetch leaves this unset.
       */
      resolveToBatch?: {
        responseKey: string;
        /** Parent property path for the join key (`authorId`, `sku`). */
        keyField: string;
        /** Subgraph arg path for the packed keys (`ids`, `filters.SKU.in`). */
        keysArg: string;
        /** Optional result property used to re-associate rows to keys. */
        valueKeyField?: string;
        /** Gateway field returns a list (valueKeyField buckets stay arrays). */
        listReturnType?: boolean;
        resultPath?: string;
        /** Subgraph root field to call (selection already wrapped for result). */
        rootField: FieldNode;
        operation?: OperationTypeNode;
        /**
         * `@resolveTo(additionalArgs:)` / leftover string templates evaluated
         * once per batch (shared context / env; first parent as `root`).
         */
        additionalArgTemplates?: Record<string, string>;
        clientFieldNode?: FieldNode;
        /**
         * Plan-time: variables referenced by {@link clientFieldNode}.
         * Execute fills defaults without re-walking the AST.
         */
        usedVariableNames?: readonly string[];
        parentTypeName?: string;
        /** Plan-time `__typename`s matching {@link parentTypeName}. */
        possibleParentTypenames?: readonly string[];
        /**
         * Plan-time: gateway field output type (wrappers preserved) so execute
         * does not re-`getFields()` for prepare/coerce.
         */
        gatewayFieldType?: GraphQLOutputType;
        /** Source root type name (for rebuilding abstract `result` wrappers). */
        sourceTypeName?: string;
        /** Gateway field return type name (concrete wrapper under abstract result). */
        gatewayReturnTypeName?: string;
        /** Optional `@resolveTo(resultType:)`. */
        /** Classic `@resolveTo(sourceSelectionSet:)` for LocalField rematerialize. */
        sourceSelectionSet?: string;
        /** Classic `@resolveTo(resultType:)` for LocalField rematerialize. */
        resultType?: string;
      };
      /** Nested hops after this batch completes (resolveToBatch / Island parity). */
      continue?: StitchPlanNode;
    }
  | {
      kind: 'Island';
      /** Stable id for dataflow execute. */
      id?: string;
      completesIds?: string[];
      dependsOn?: string[];
      parentTypeName: string;
      /** Plan-time kind of {@link parentTypeName} (skip execute-time classify). */
      parentTypeKind?: StitchCompositeTypeKind;
      /**
       * Concrete (+ abstract) `__typename`s that match {@link parentTypeName}.
       * Execute filters parents by set membership — no `isTypeSubTypeOf`.
       */
      possibleParentTypenames?: readonly string[];
      /** Plan-time: Island field named type is a leaf (LOCAL_ROOT_LEAF). */
      gatewayFieldIsLeaf?: boolean;
      /**
       * Plan-time: Island field output type (wrappers preserved) so execute
       * GraphQLResolveInfo does not re-`getFields()` for `returnType`.
       */
      gatewayFieldType?: GraphQLOutputType;
      /**
       * Plan-time: variables referenced by {@link fieldNode} (+ fragment closure).
       * Execute fills defaults without re-walking the AST.
       */
      usedVariableNames?: readonly string[];
      /** Plan-time: named fragments reachable from {@link fieldNode}. */
      usedFragmentNames?: readonly string[];
      /**
       * Plan-time document for root `__schema` / `__type` Islands (passed to
       * createDefaultExecutor). Built once so execute does not rebuild AST.
       */
      document?: DocumentNode;
      fieldNode: FieldNode;
      /**
       * Nested Island: resolve the local field on every object at these paths
       * (e.g. `Book.author` under `books`). Omit for root Islands.
       */
      flattenPaths?: PathSegment[][];
      /**
       * Encapsulate `@resolveTo(sourceFieldName: "__typename")`: write this
       * string without calling a field resolver (no additionalResolvers bridge).
       */
      resolveToTypename?: string;
      /** Federated follow-up after the local resolver returns a merge key. */
      continue?: StitchPlanNode;
      /** When set, Island runs only if every clause matches. */
      runIf?: StitchRunIf;
    }
  | {
      /**
       * Runtime `@skip`/`@include` branch. `condition` is the variable name;
       * true -> ifClause, otherwise elseClause. Evaluated at execute so the
       * plan shape stays variable-independent.
       */
      kind: 'Condition';
      condition: string;
      ifClause?: StitchPlanNode;
      elseClause?: StitchPlanNode;
    }
  | {
      /**
       * Subscription root `@resolveTo(pubsubTopic:)`: subscribe once, then run
       * {@link continue} per event (Fetch/BatchFetch hydration on the payload).
       */
      kind: 'PubSubSubscribe';
      parentTypeName: string;
      fieldNode: FieldNode;
      responseKey: string;
      /** Topic template (Mesh string interpolator). */
      pubsubTopic: string;
      filterBy?: string;
      /** Optional valuesFromResults path on the payload. */
      result?: string;
      continue?: StitchPlanNode;
    };

/** Shared empty fragments map (incomplete plans / stub ResolveInfo). */
export const EMPTY_FRAGMENTS: Record<string, FragmentDefinitionNode> = Object.freeze({});

/** Shared empty Parallel root for incomplete / collapsed-empty plans. */
export const EMPTY_PARALLEL: Extract<StitchPlanNode, { kind: 'Parallel' }> = Object.freeze({
  kind: 'Parallel',
  nodes: Object.freeze([]) as readonly StitchPlanNode[] as StitchPlanNode[],
});

/**
 * Cached in-degree schedule for continuous dispatch. Hop indices match
 * {@link collectExecutableHops} order. Prefer `runIf` (var-independent hop set)
 * so the schedule can always be cached; omitted only when Condition remains.
 */
export interface StitchPlanSchedule {
  /** How many predecessor hops each hop waits for. */
  waits: number[];
  /** Hop indices that wait on each hop. */
  dependents: number[][];
}

export interface StitchPlan {
  operation: OperationDefinitionNode;
  fragments: Record<string, FragmentDefinitionNode>;
  root: StitchPlanNode;
  /** Operation root type name (Query/Mutation/Subscription) — plan-time. */
  rootTypeName: string;
  /**
   * Precomputed schedule for `root` when it has no Condition. Execute rebuilds
   * from the selected branch when Condition is present. With `runIf`-only plans
   * the hop set is fixed and schedule is always present.
   */
  schedule?: StitchPlanSchedule;
  /**
   * Operation variable defaults from the document AST. Execute fills a missing
   * variable into `variableValues` on first read (Condition / runIf / hop args).
   */
  variableDefaults?: Record<string, any>;
  /** When true, executor must fall back to schema execute. */
  incomplete: boolean;
  /** Reasons the plan is incomplete (hooks, unsupported nodes, etc.). */
  incompleteReasons: string[];
}

export interface BackboneExecutionContext {
  schema: GraphQLSchema;
  document: DocumentNode;
  operation: OperationDefinitionNode;
  fragments: Record<string, FragmentDefinitionNode>;
  /** Resolved once from {@link StitchPlan.rootTypeName} — no per-hop lookup. */
  rootType: GraphQLObjectType;
  /**
   * Schema-wide typename membership from
   * {@link StitchingInfo.possibleTypenameSetsByType}.
   */
  typeConditionMembers: ReadonlyMap<string, ReadonlySet<string>>;
  /** Schema-wide abstract names from {@link StitchingInfo.abstractTypeNameSet}. */
  abstractTypeNames: ReadonlySet<string>;
  /**
   * Schema-wide stitching stamps (mergedTypes, compositeTypeKindByName, …).
   * Resolved once at execute entry — hops read this instead of re-`getStitchingInfo`.
   */
  stitchingInfo?: StitchingInfo;
  /**
   * Convenience alias of {@link stitchingInfo.compositeTypeKindByName}
   * (absent when StitchingInfo was never completed).
   */
  compositeTypeKindByName?: Readonly<Record<string, 'OBJECT' | 'INTERFACE' | 'UNION'>>;
  variableValues: Record<string, any>;
  /**
   * Explicit client/wire values for raw subgraph hops (GQL17 `sources[].value`).
   * Islands / local resolvers use {@link variableValues} (coerced). When absent,
   * raw hops fall back to `variableValues`.
   */
  wireVariableValues?: Record<string, any>;
  /**
   * Names the client actually supplied (GQL17 `sources` with own `value`,
   * including null). Raw hop binders forward these; plan defaults without a
   * client value stay off the wire so subgraphs see AST defaults.
   */
  suppliedVariableNames?: ReadonlySet<string>;
  /** From {@link StitchPlan.variableDefaults}; used by on-demand fill. */
  variableDefaults?: Record<string, any>;
  contextValue: any;
  rootValue: any;
  signal?: AbortSignal;
  data: Record<string, any>;
  errors: Error[];
  /**
   * Representation-hash → entity object for reuse across hops (always on for
   * queries; skipped for mutations / after errors).
   */
  entityByRepHash?: Map<string, Record<string, any>>;
  /**
   * Contextual hops may shallow-fork a shared parent so distinct context groups
   * do not leak writes. Ordinary merges into the source must also reach every
   * fork, otherwise a race (fork before ordinary write) drops fields on one
   * response position.
   */
  entityForks?: WeakMap<Record<string, any>, Array<Record<string, any>>>;
  /**
   * Plan root for execute-time sibling lookups (e.g. whether a concrete
   * resolveToWrite hop will replace an abstract hop for the same responseKey).
   */
  planRoot?: StitchPlanNode;
  /**
   * Set when a non-null mutation root field fails. Remaining hops (including
   * later mutation roots) are released without running — graphql-js /
   * classic stitching parity (no further side effects once data is null).
   */
  abortRemainingHops?: boolean;
  /**
   * Shared-root Parallel recovery: expand whole-root errors onto selected
   * payload leaves. Ordinary root fetches keep errors at the root key.
   */
  expandRootErrorsToLeaves?: boolean;
}
