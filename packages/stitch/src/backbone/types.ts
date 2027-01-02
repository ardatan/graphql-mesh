import type {
  ArgumentNode,
  DocumentNode,
  FieldNode,
  FragmentDefinitionNode,
  GraphQLOutputType,
  GraphQLResolveInfo,
  GraphQLSchema,
  OperationDefinitionNode,
  OperationTypeNode,
  SelectionSetNode,
} from 'graphql';
import type { ClientResponseKeys, Subschema } from '@graphql-tools/delegate';
import type { EntityReuseStore } from './execute/entityReuse.js';
import type { MergeFieldAliasRestore } from './mergeEntry.js';
import type { ProjectionPlan } from './plan/projection/types.js';
import type { ResolveToArgValue } from './plan/resolveTo/arg/index.js';
import type { QueryPlanVariableCoercers } from './plan/variableCoercers.js';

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
 * Node `runIf` in DNF: OR of AND-groups. Missing/`undefined` means always run.
 * Example: `[[{a,true},{b,false}],[{c,true}]]` ⇒ `(a && !b) || c`.
 * DNF of AND-groups for Fetch/BatchFetch `runIf` (`||` / `&&`).
 */
export type StitchRunIf = StitchRunIfClause[][];

export interface StitchScopedDependencyRemaps {
  path: readonly PathSegment[];
  /** Concrete types required at a depth of {@link path}. Depth 1 is the root field value. */
  guards: ReadonlyArray<{ depth: number; types: ReadonlySet<string> }>;
  remaps: Record<string, string>;
}

/**
 * One entity list of a BatchFetch that needs more than one. Each list is its
 * own aliased merge field in the same request.
 */
export interface StitchEntityList {
  /** Response alias of the merge field for this list. */
  responseKey: string;
  /** Variable that carries the entities of this list. */
  variableName: string;
  /** Members of `aliases` whose entities go into this list. */
  aliasIndices: number[];
}

/**
 * One node inside a multi-type BatchFetch. The batched document uses a single
 * merge field (from MergedTypeConfig.fieldName) with inline fragments when
 * needed, or one per {@link StitchEntityList}; `alias` is only a stable id for
 * plan dumps / debugging (results are sliced by key ranges).
 */
export interface StitchBatchAlias {
  /** Stable id for this node (`_e0`, ...) - not a response field alias. */
  alias: string;
  entityTypeName: string;
  /** Subgraph-local selection (foreign fields stripped at plan time). */
  selectionSet: SelectionSetNode;
  flattenPaths: PathSegment[][];
  /** Merge-arg variable that carries this alias's entities (e.g. `reps`). */
  representationsVariable?: string;
  /**
   * Restore map when this alias's merge selection aliased conflicting fields.
   * Execute renames those subgraph keys back to the client response keys.
   */
  fieldAliasRestore?: MergeFieldAliasRestore;
  /** Per-alias `@skip`/`@include` gate; off aliases send no representations. */
  runIf?: StitchRunIf;
  /**
   * Ready-set this alias had before a cross-wave fold. Execute ignores it.
   * A later split uses it when the unioned batch wait would delay a
   * `@requires` consumer.
   */
  dependsOn?: string[];
  /** True when {@link selectionSet} is scalar/enum leaves only. */
  leafOnly?: boolean;
  /** Leaf response keys compiled from {@link selectionSet}. */
  leafKeySelection?: StitchLeafKeyNode[];
  reuseSelection?: StitchReuseSelection;
  /**
   * One group per {@link flattenPaths} entry. Parents in different groups get separate copies of
   * a shared entity result. An empty list copies it for every parent.
   */
  sharedResultGroups?: readonly number[];
  /** Requirement names that merge callbacks read from an isolated alias. */
  dependencyRemaps?: Record<string, string>;
  /** Remaps that apply on one flatten path and for certain types along it. */
  dependencyRemapsByScope?: readonly StitchScopedDependencyRemaps[];
  stitchKeyInjects?: StitchKeyInject[];
  /** Planner-marked private typename aliases compiled from {@link selectionSet}. */
  stitchTypenameInjects?: StitchTypenameInject[];
  nullEntityLeafNames?: readonly string[];
  /** Merge-key field names for this batch node subschema. */
  mergeKeyNames?: readonly string[];
  /** Merge-key field names across every merged selection set of this type. */
  allMergeKeyNames?: readonly string[];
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
 * returned from `buildQueryPlan` collapses them to a flat `Parallel` bag (or
 * a single node); execute schedules solely from `dependsOn` / `completesIds`.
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

/**
 * Plan-time context bridge binds. `paths[i]` matches the Fetch `flattenPaths[i]`.
 * `byDepth[depth][mask][argIndex]` is the bound selection path when the context
 * args whose bits are set in `mask` share that provider depth.
 */
export interface StitchLeafKeyNode {
  key?: string;
  /** `@skip`/`@include` conditions of this selection. */
  gate?: StitchRunIf;
  typeCondition?: string;
  children?: StitchLeafKeyNode[];
}

export interface StitchContextAliasRewriteSite {
  variables: Array<{ path: Array<string | number>; name: string }>;
  spreads: Array<{ path: Array<string | number>; name: string }>;
}

/** Plan-time pieces of a contextual alias document. Execute fills group copies. */
export interface StitchContextAliasTemplate {
  operation: OperationDefinitionNode;
  fragments: FragmentDefinitionNode[];
  fields: FieldNode[];
  responseKeys: string[];
  groupedDefinitions: NonNullable<OperationDefinitionNode['variableDefinitions']>[number][];
  sharedDefinitions: NonNullable<OperationDefinitionNode['variableDefinitions']>[number][];
  groupedVariables: string[];
  reservedVarNames: string[];
  fieldSites: StitchContextAliasRewriteSite[];
  fragmentSites: StitchContextAliasRewriteSite[];
  groupedDefinitionSites: StitchContextAliasRewriteSite[];
}

/** One source-document variable to bind at execute for a delegated hop. */
export interface StitchDelegatedVariableBind {
  name: string;
  /** Field argument that feeds this variable before request transforms. */
  argName?: string;
  /**
   * Client operation variable that supplies this argument when the original
   * field argument was a variable. Omitted for literal / generated-only binds
   * so execute does not treat an unrelated same-named client variable as wire.
   */
  clientVariableName?: string;
}

export interface StitchDelegatedDocument {
  /**
   * Prepared gateway document before request transforms. Execute runs
   * transformRequest with real args and context from this document.
   */
  document: DocumentNode;
  /**
   * Same as {@link document}. Kept for stamps that still name the prepared
   * document separately from a plan-time transformed document.
   */
  sourceDocument: DocumentNode;
  fieldName: string;
  argVariables: Record<string, string>;
  /** Argument names on {@link sourceDocument}, before request transforms rename them. */
  sourceArgVariables: Record<string, string>;
  /**
   * Plan-time bind list for {@link sourceDocument} variables. Each entry is one
   * execute write: optional {@link StitchDelegatedVariableBind.argName} means
   * the runtime field arg is the coerced/runtime source; optional
   * {@link StitchDelegatedVariableBind.clientVariableName} is the only client
   * wire name consulted when the bind name itself is absent from the wire bag.
   * Omitted when the source document has no variables.
   */
  sourceVariableBinds?: readonly StitchDelegatedVariableBind[];
  /** Omitted when the prepared source document has no variables. */
  variableNames?: string[];
}

export interface StitchHydrateSelection {
  kind: 'field' | 'fragment';
  gate?: StitchRunIf;
  /** Schema field name. Absent on fragment nodes. */
  fieldName?: string;
  responseKey?: string;
  composite?: boolean;
  fragName?: string;
  typeCondition?: string;
  /** Original field arguments; restored when rebuilding FieldNodes for merge. */
  arguments?: readonly ArgumentNode[];
  children?: StitchHydrateSelection[];
}

/**
 * Plan-time coverage tree. Execute compares two trees with skip/include values.
 * Source trees omit fields that sit only under a typed inline fragment.
 */
export interface StitchCoverageNode {
  kind: 'field' | 'inline' | 'spread';
  gate?: StitchRunIf;
  /** Literal `@skip(if: true)` / `@include(if: false)`. Checked only when values are present. */
  omit?: boolean;
  responseKey?: string;
  argsSig?: string;
  /** Source-side typed fragment: its fields do not prove coverage. */
  typed?: boolean;
  children?: StitchCoverageNode[];
}

export interface StitchPublishRootField {
  responseKey: string;
  nullable: boolean;
  gate?: StitchRunIf;
}

export type StitchReuseNode =
  | { kind: 'typename' }
  | { kind: 'field'; key: string; args: boolean; children?: StitchReuseNode[] }
  | { kind: 'fragment'; typeCondition?: string; children: StitchReuseNode[] }
  | { kind: 'other' };

export interface StitchReuseSelection {
  leafOnly: boolean;
  topKeys: string[];
  hasArguments: boolean;
  nodes: StitchReuseNode[];
  /** True when reused nested objects must be copied, because other nodes write below them. */
  copyNested?: boolean;
  /** True when no response key of the selection is a property that objects inherit. */
  plainKeys?: boolean;
}

export interface StitchKeyInject {
  responseKey: string;
  fieldName: string;
  inject: boolean;
  /** Inject stays on its alias; the owning fetch remaps the name its callback reads. */
  scoped?: boolean;
  typeCondition?: string;
  children?: StitchKeyInject[];
}

/**
 * Plan-compiled planner `__stitch_typename` injects. Same tree shape as
 * {@link StitchKeyInject}; execute promotes `inject: true` response keys onto
 * `RUNTIME_TYPENAME` without walking GraphQL selection ASTs.
 */
export type StitchTypenameInject = StitchKeyInject;

export interface StitchFinalizeRootField {
  responseKey: string;
  nullable: boolean;
}

export interface StitchContextPathBinds {
  paths: Array<{
    byDepth: Array<Array<Array<StitchContextPathSegment[] | null>>>;
  }>;
}

export interface AncestorTypeGuard {
  /** Path depth in `collectEntitiesWithAncestorsAtPath` (`1` = root field value). */
  depth: number;
  /** Runtime concrete types / abstract supertypes the ancestor must satisfy. */
  types: readonly string[];
}

export type PlanDraftNode =
  | { kind: 'Sequence'; nodes: PlanDraftNode[] }
  | { kind: 'Parallel'; nodes: PlanDraftNode[] }
  | {
      kind: 'Fetch';
      /** Stable id for dataflow execute. */
      id?: string;
      /**
       * When same-type multi-path Fetches were collapsed, all original ids
       * that this node satisfies for downstream dependsOn.
       */
      completesIds?: string[];
      /** Fetch/BatchFetch ids that must complete first. */
      dependsOn?: string[];
      /** Target subschema for this node. */
      subschema: Subschema;
      /** Root field nodes write into `data[responseKey]`. */
      rootField?: FieldNode;
      /**
       * Same-subgraph root fields fetched in one HTTP call. When set, execute
       * writes every field. {@link rootField} stays the first field so existing
       * root checks still see a root Fetch.
       */
      rootFields?: FieldNode[];
      /** Key injects aligned with {@link rootFields}. */
      rootFieldKeyInjects?: Array<StitchKeyInject[] | undefined>;
      /** Typename injects aligned with {@link rootFields}. */
      rootFieldTypenameInjects?: Array<StitchTypenameInject[] | undefined>;
      /**
       * Declaring parent type for `@resolveTo` / local nodes (concrete or
       * interface). Used to filter parents and resolve `{args.*}` defaults.
       */
      parentTypeName?: string;
      /**
       * Additional enclosing fragment type conditions that a runtime parent
       * must satisfy on top of {@link parentTypeName} (e.g.
       * `... on ProductEvent { ... on Event { author } }`).
       */
      parentTypeGuard?: readonly string[];
      /**
       * Enclosing fragment type conditions inherited from ancestor depths when
       * descending across fields (e.g. `... on ProductEvent { details { author } }`).
       */
      ancestorTypeGuards?: readonly AncestorTypeGuard[];
      /** Entity nodes: type used for merge field / merge resolver. */
      entityTypeName?: string;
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
       * When set, node runs only if any DNF AND-group matches `variableValues`.
       * Root `@skip`/`@include` stamp runIf so the node set stays cacheable.
       */
      runIf?: StitchRunIf;
      contextArguments?: StitchContextArgument[];
      /**
       * Merge field name stamped for a contextual Fetch document.
       * Execute reads this instead of looking up the merge entry again.
       */
      mergeFieldName?: string;
      /** GraphQL argument name that `argsFromKeys` fills for the merge field. */
      mergeArgName?: string;
      /**
       * True when the merge field returns a list. Singleton merge fields
       * cannot alias context groups into one request.
       */
      mergeReturnsList?: boolean;
      /**
       * True when every context argument type is nullable, so groups may alias.
       * Group count is still runtime.
       */
      contextCanAlias?: boolean;
      /** `[mergeVariableName, ...context variable names]` for alias rewrite. */
      groupVariableNames?: readonly string[];
      /**
       * Client operation variable names plus context variable names.
       * Merge-arg remap and alias rewrite must avoid these.
       */
      reservedVariableNames?: ReadonlySet<string>;
      /**
       * Bridge ResponseKey binds per flatten path, provider depth, and the
       * bitmask of context args that share that depth.
       */
      contextPathBinds?: StitchContextPathBinds;
      /** Plan-time alias document template. Execute fills it for the group count. */
      contextAliasTemplate?: StitchContextAliasTemplate;
      /** Leaf response keys compiled from {@link selectionSet}. */
      leafKeySelection?: StitchLeafKeyNode[];
      /** Leaf response keys compiled from {@link rootField} selection. */
      rootLeafKeySelection?: StitchLeafKeyNode[];
      /** Subgraph request document for resolveTo / transformed root nodes. */
      delegatedDocument?: StitchDelegatedDocument;
      /** Delegated selection coverage tree. Execute compares it to {@link neededCoverage}. */
      delegatedCoverage?: StitchCoverageNode[];
      /** Client selection the concrete node must cover before abstract suppression. */
      neededCoverage?: StitchCoverageNode[];
      reuseSelection?: StitchReuseSelection;
      /**
       * One group per {@link flattenPaths} entry. Parents in different groups get separate copies
       * of a shared entity result. An empty list copies it for every parent.
       */
      sharedResultGroups?: readonly number[];
      /** Requirement names that merge callbacks read from an isolated alias. */
      dependencyRemaps?: Record<string, string>;
      /** Remaps that apply on one flatten path and for certain types along it. */
      dependencyRemapsByScope?: readonly StitchScopedDependencyRemaps[];
      stitchKeyInjects?: StitchKeyInject[];
      /** Planner-marked private typename aliases compiled from the node selection. */
      stitchTypenameInjects?: StitchTypenameInject[];
      selectedFieldNames?: readonly string[];
      rootTopResponseKeys?: readonly string[];
      /**
       * Plan-time key for same-path entity Fetch grouping
       * (`JSON.stringify(flattenPaths)`). Execute reads this instead of
       * stringifying on every ready-set.
       */
      entityPathKey?: string;
      nullEntityLeafNames?: readonly string[];
      /** Merge-key field names for this node subschema. */
      mergeKeyNames?: readonly string[];
      /** Merge-key field names across every merged selection set of this type. */
      allMergeKeyNames?: readonly string[];
      /**
       * True when {@link selectionSet} is scalar/enum leaves only.
       * Execute skips {@link isLeafOnlySelection} when this is set.
       */
      leafOnly?: boolean;
      /**
       * Plan-time variables referenced by `resolveToWrite.clientFieldNode`.
       */
      usedVariableNames?: readonly string[];
      /**
       * Root / transform Fetch: true when {@link rootField} needs
       * `getArgumentValues` (AST args or schema defaults).
       */
      needsArgumentValues?: boolean;
      /**
       * Node ids whose results may already cover this entity selection.
       * Execute may copy by representation hash and skip HTTP.
       */
      reuseFrom?: string[];
      /**
       * When set with {@link prefetchFlattenPaths}, syncTopo may start entity
       * HTTP after these predecessors (a proper subset of {@link dependsOn})
       * so nested-path wiring still waits on the full barrier while reuse is
       * seeded from root-depth parents.
       */
      prefetchDependsOn?: string[];
      /** Root-depth flatten paths used for {@link prefetchDependsOn} HTTP. */
      prefetchFlattenPaths?: PathSegment[][];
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
         * Full `@resolveTo(sourceArgs:)` templates / literal values for execute
         * (`{root}`, `{root.*}`, `{args.*}`, `{context.*}`, `{env.*}`, `{info.*}`,
         * string/number/boolean/null/array literals, modifiers). Keys may be
         * dotted or bracketed destinations (`input.id`, `input.ids[0]`).
         */
        sourceArgTemplates?: Record<string, ResolveToArgValue>;
        /** String `sourceArgs` JSONSelection (execute via applySelection). */
        sourceArgsJsonSelection?: string;
        /** Gateway field node (for `{args.*}` via getArgumentValues). */
        clientFieldNode?: FieldNode;
        /**
         * Plan-time variables referenced by {@link clientFieldNode}.
         * Execute fills defaults without re-walking the AST.
         */
        usedVariableNames?: readonly string[];
        /**
         * True when execute must run `getArgumentValues` on
         * {@link clientFieldNode} (`{args.*}` templates / argsFromFieldArgs).
         */
        needsFieldArgs?: boolean;
        resultPath?: string;
        /** JSONSelection applied to the subgraph payload before write-back. */
        resultSelection?: string;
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
      };
      /** Nested nodes after this Fetch completes (same dataflow barrier as Island). */
      continue?: PlanDraftNode;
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
      /** Multi-type / multi-selection nodes -> one subgraph HTTP call. */
      aliases: StitchBatchAlias[];
      /** Prebuilt merge document for one HTTP round-trip. */
      document?: DocumentNode;
      /**
       * Set when the members need separate entity lists, because their entities
       * were loaded with different `@requires` inputs.
       */
      entityLists?: StitchEntityList[];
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
      /** `document` skips the selection of each alias whose own `runIf` is off. */
      documentHasRunIf?: boolean;
      /** Node-level gate (DNF); also checked before any alias work. */
      runIf?: StitchRunIf;
      reuseFrom?: string[];
      /** Per-batch node context args (applied when aliases share grouping). */
      contextArguments?: StitchContextArgument[];
      /** Enclosing fragment type conditions that runtime parents must satisfy. */
      parentTypeGuard?: readonly string[];
      /** Enclosing fragment type conditions inherited from ancestor depths. */
      ancestorTypeGuards?: readonly AncestorTypeGuard[];
      /**
       * `@resolveTo` batch join (`keysArg` / `keyField`): one subgraph root
       * field call for all parents at alias flattenPaths, write `responseKey`.
       * Entity merge BatchFetch leaves this unset.
       */
      resolveToBatch?: {
        responseKey: string;
        /** Parent property path for the join key (`authorId`, `sku`). */
        keyField?: string;
        /** Subgraph arg path for packed keys (`ids`, `filters.SKU.in`); omitted when `sourceArgsJsonSelection` uses `$batch`. */
        keysArg?: string;
        /** Optional result property used to re-associate rows to keys. */
        valueKeyField?: string;
        /** Gateway field returns a list (valueKeyField buckets stay arrays). */
        listReturnType?: boolean;
        resultPath?: string;
        /** Subgraph root field to call (selection already wrapped for result). */
        rootField: FieldNode;
        operation?: OperationTypeNode;
        /**
         * `@resolveTo(additionalArgs:)` / leftover templates and literal values
         * evaluated per batch group.
         */
        additionalArgTemplates?: Record<string, ResolveToArgValue>;
        /** String `additionalArgs` JSONSelection beside packed keys / `$batch` sourceArgs. */
        additionalArgsJsonSelection?: string;
        /** String `sourceArgs` with `$batch` — full subgraph args via applySelection. */
        sourceArgsJsonSelection?: string;
        resultSelection?: string;
        clientFieldNode?: FieldNode;
        /**
         * Plan-time: variables referenced by {@link clientFieldNode}.
         * Execute fills defaults without re-walking the AST.
         */
        usedVariableNames?: readonly string[];
        /**
         * True when execute must run `getArgumentValues` on
         * {@link clientFieldNode} for additionalArgs / `$args` selections.
         */
        needsFieldArgs?: boolean;
        parentTypeName?: string;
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
      /** Nested nodes after this batch completes (resolveToBatch / Island parity). */
      continue?: PlanDraftNode;
      /** Subgraph request document for a resolveTo batch node. */
      delegatedDocument?: StitchDelegatedDocument;
      delegatedCoverage?: StitchCoverageNode[];
      neededCoverage?: StitchCoverageNode[];
    }
  | {
      kind: 'Island';
      /** Stable id for dataflow execute. */
      id?: string;
      completesIds?: string[];
      dependsOn?: string[];
      parentTypeName: string;
      /** Enclosing fragment type conditions that runtime parents must satisfy. */
      parentTypeGuard?: readonly string[];
      /** Enclosing fragment type conditions inherited from ancestor depths. */
      ancestorTypeGuards?: readonly AncestorTypeGuard[];
      fieldNode: FieldNode;
      /**
       * Plan-time variables referenced by {@link fieldNode}.
       * Execute fills defaults without re-walking the AST.
       */
      usedVariableNames?: readonly string[];
      /**
       * True when execute must run `getArgumentValues` (AST args or schema
       * argument defaults). False skips coerce/bind for this Island.
       */
      needsArgumentValues?: boolean;
      /** Plan-time introspection document for `__schema` / `__type`. */
      document?: DocumentNode;
      variableNames?: readonly string[];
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
      continue?: PlanDraftNode;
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
      ifClause?: PlanDraftNode;
      elseClause?: PlanDraftNode;
    }
  | {
      /**
       * Subscription root `@resolveTo(pubsubTopic:)` / `@pubsubOperation`:
       * subscribe once, then per event hydrate missing entity fields (so event
       * leaves win) and run {@link continue} (nested gateway-local nodes and
       * their follow-ups).
       */
      kind: 'Subscription';
      parentTypeName: string;
      fieldNode: FieldNode;
      /**
       * True when subscribe must run `getArgumentValues` (topic `{args.*}` /
       * AST args / schema defaults).
       */
      needsArgumentValues?: boolean;
      responseKey: string;
      /** Topic template (Mesh string interpolator). */
      pubsubTopic: string;
      filterBy?: string;
      /** Optional valuesFromResults path on the payload. */
      result?: string;
      /** Optional JSONSelection mapping the bus payload to the GraphQL field value. */
      selection?: string;
      /** Plan-time field dependency table (including `@resolveTo` deps) for event hydration. */
      fieldNodesByField?: Record<string, Record<string, FieldNode[]>>;
      /** Selection execution hydrate walks with skip/include values and runtime type. */
      hydrateSelection?: StitchHydrateSelection[];
      hydrateDepSelections?: Record<string, Record<string, StitchHydrateSelection[]>>;
      continue?: PlanDraftNode;
    };

/** Shared empty fragments map (incomplete plans / stub ResolveInfo). */
export const EMPTY_FRAGMENTS: Record<string, FragmentDefinitionNode> = Object.freeze({});

/** Shared frozen empty array for plan/execute read-only fallbacks (no alloc). */
export const EMPTY_ARRAY: readonly never[] = Object.freeze([]) as readonly never[];

/** Shared frozen null-prototype empty object for read-only execute fallbacks. */
export const EMPTY_OBJECT: Readonly<Record<string, never>> = Object.freeze(Object.create(null));

/** Shared empty Parallel root for incomplete / collapsed-empty plans. */
export const EMPTY_PARALLEL: Extract<PlanDraftNode, { kind: 'Parallel' }> = Object.freeze({
  kind: 'Parallel',
  nodes: EMPTY_ARRAY as readonly PlanDraftNode[] as PlanDraftNode[],
});

/**
 * Cached in-degree dependencies for continuous dispatch. Node indices match
 * {@link collectExecutableNodes} order. Prefer `runIf` (var-independent node set)
 * so the dependencies can always be cached; omitted only when Condition remains.
 */
export interface QueryPlanDependencies {
  /** How many predecessor nodes each node waits for. */
  waits: number[];
  /** Node indices that wait on each node. */
  dependents: number[][];
}

/**
 * Flat execute execution compiled once with the stitch plan. Sync topo mode
 * runs nodes in {@link topoOrder} without the per-request dataflow pump.
 * `dataflow` mode keeps the generic pump and reads the same nodes and dependencies.
 */
export type QueryPlanNode =
  | Extract<PlanDraftNode, { kind: 'Fetch' }>
  | Extract<PlanDraftNode, { kind: 'BatchFetch' }>
  | Extract<PlanDraftNode, { kind: 'Island' }>;

/** Compiled subscription node kept on the execute plan. */
export type QueryPlanSubscriptionNode = Extract<PlanDraftNode, { kind: 'Subscription' }>;

export interface QueryPlanNodes {
  nodes: QueryPlanNode[];
  dependencies: QueryPlanDependencies;
  /** Kahn order over {@link nodes} indices. */
  topoOrder: number[];
  mode: 'syncTopo' | 'dataflow';
  /** Concrete `@resolveTo` nodes activeConcreteNode checks without walking a tree. */
  concreteNodes: QueryPlanNode[];
}

/**
 * Compiled execute plan. The node tree is a build-time intermediate only.
 * Condition plans keep both branch plans; execute picks one from the variable.
 */
export interface QueryPlanExecution extends QueryPlanNodes {
  subscription?: QueryPlanSubscriptionNode;
  /** Continue nodes for {@link subscription}. Absent when the plan has no subscription. */
  continuePlan?: QueryPlanNodes;
  /** Flatten paths of continue nodes, collected while the continue tree still exists. */
  continueFlattenPaths: PathSegment[][];
  branches?: {
    condition: string;
    ifPlan: QueryPlanNodes;
    elsePlan: QueryPlanNodes;
  };
}

/**
 * One `@pubsubPublish` site collected at plan time for a mutation.
 * Execute walks `responsePath` in `ctx.data` (or fusion uses type+field metadata).
 */
export interface QueryPlanPublishField {
  parentTypeName: string;
  fieldName: string;
  /** Client response keys from the mutation root to this publish field. */
  responsePath: string[];
  pubsubTopic: string;
  selection?: string;
}

/**
 * Plan-level publish descriptor: "publish this mutation result".
 * Not a scheduled node; runs after dataflow with a fusion-injected callback.
 */
export interface QueryPlanPublish {
  fields: QueryPlanPublishField[];
  keyAliasPrefix: string;
  typenameAlias: string;
  didInjectKeys: boolean;
}

/** The fields of a `Query` below another field that need a root operation of their own. */
export interface NestedRootOperation {
  document: DocumentNode;
  /** Response keys from the operation root to the `Query` object, without list indices. */
  path: readonly string[];
  /** Type of the field at each segment of {@link path}. */
  types: readonly GraphQLOutputType[];
  /** Response key that is present on every `Query` object this operation belongs to. */
  marker: string;
  responseKeys: Set<string>;
  /** Response keys of the `Query` object in the order of the client operation. */
  order: readonly string[];
  /** Client field nodes that {@link document} selects at its root. */
  fields: Set<FieldNode>;
}

export interface NestedRoots {
  /** The client operation without the fields of {@link operations}. */
  document: DocumentNode;
  operations: readonly NestedRootOperation[];
}

export interface QueryPlan {
  /** When set, {@link operation} and {@link plan} belong to `nestedRoots.document`. */
  nestedRoots?: NestedRoots;
  /**
   * Set when a mutation field returns a `Query` with {@link nestedRoots}. Each root
   * field runs as its own operation, so a later mutation cannot change what an
   * earlier payload reads.
   */
  serialOperations?: ReadonlyArray<{ responseKey: string; document: DocumentNode }>;
  operation: OperationDefinitionNode;
  fragments: Record<string, FragmentDefinitionNode>;
  /**
   * Compiled execute plan. Built for every stitch plan. Sync topo and dataflow
   * both read nodes, dependencies, and topo order. On a subscription, `nodes` are the
   * continue nodes and `continuePlan` is the execution those events run.
   */
  plan: QueryPlanExecution;
  /**
   * Entity-reuse consumers (subschema+type node counts and lean snapshot keys).
   * Execute uses this instead of walking the plan root on first request.
   */
  entityReusePlanIndex?: Map<
    string,
    {
      entityNodeCount: number;
      topKeys: Set<string>;
    }
  >;
  /**
   * True when the client operation declares at least one variable.
   * Execute skips dual-bag / lazy coerce / serialize-back when false.
   * Hop-generated variables (merge keys, context args, resolveTo binds) still run.
   */
  hasClientVariables?: boolean;
  /**
   * Plan-time: entire operation is root Fetch(es) to one transform-free
   * subschema (no merge / resolveTo / Island / publish). Direct executor
   * (`request.info == null`) may forward the client document as-is.
   */
  passthrough?: { subschema: Subschema };
  /**
   * Plan-time per-variable coercers (default / non-null / input parse). The
   * direct executor path runs each coercer once on first variable read.
   * Defaults live only here; execute does not keep a separate defaults map.
   * Absent when {@link hasClientVariables} is false.
   */
  variableCoercers?: QueryPlanVariableCoercers;
  /**
   * Mutation `@pubsubPublish` descriptor (topic/selection/key inject). Execute
   * fires an injected publisher callback then strips injected aliases.
   */
  publish?: QueryPlanPublish;
  /**
   * Response projection execution built once with the client operation. Execute
   * walks it with coerced `variableValues` (no per-request collectFields /
   * isXType / getVariableValues).
   */
  projection?: ProjectionPlan;
  /**
   * Set when the plan stores client fields under internal response names.
   * {@link operation} and {@link fragments} then use the internal names too.
   */
  clientResponseKeys?: ClientResponseKeys;
  /**
   * True when wire projection may mutate execute objects in place.
   * Stamped with the plan so execute does not walk the plan root again.
   */
  allowsInPlaceWireProjection?: boolean;
  /** Mutation root fields used to decide whether publish must be skipped. */
  publishRootFields?: StitchPublishRootField[];
  /** Top-level root fields finalize uses for nullability bubbling. */
  finalizeRootFields?: StitchFinalizeRootField[];
  /** When true, executor must fall back to schema execute. */
  incomplete: boolean;
  /** Reasons the plan is incomplete (hooks, unsupported nodes, etc.). */
  incompleteReasons: Set<string>;
}

export interface BackboneExecutionContext {
  schema: GraphQLSchema;
  document: DocumentNode;
  operation: OperationDefinitionNode;
  fragments: Record<string, FragmentDefinitionNode>;
  variableValues: Record<string, any>;
  /**
   * Flat client/wire values for raw subgraph nodes. Set from `params.variables`,
   * `request.variables`, or GraphQL 16 serialize-back. When this map is absent,
   * nodes read GraphQL 17 {@link variableSources} directly. Islands / local
   * resolvers use {@link variableValues} (coerced).
   */
  wireVariableValues?: Record<string, any>;
  /**
   * GraphQL 17 variable `sources` from the request's own coercion (direct
   * executor path). Absent on GraphQL 16 and when the caller already coerced.
   */
  variableSources?: Record<string, unknown>;
  /** From {@link QueryPlan.variableCoercers}; on-demand default / coerce fill. */
  variableCoercers?: QueryPlanVariableCoercers;
  contextValue: any;
  rootValue: any;
  signal?: AbortSignal;
  data: Record<string, any>;
  errors: Error[];
  /**
   * Entity reuse store: WeakMap(subschema) → type → leaf hash → snapshot.
   * Nested maps avoid concatenating subschema+type into every Map key on the
   * remember/tryReuse hot path. Skipped for mutations / after errors.
   */
  entityByRepHash?: EntityReuseStore;
  /**
   * Plan-time entity-reuse consumers (subschema+type node counts and lean
   * snapshot keys). When set, remember/seed only runs when a later entity node
   * can benefit; snapshots keep only those top-level keys.
   */
  entityReusePlanIndex?: Map<
    string,
    {
      entityNodeCount: number;
      /** Top-level response keys; `*` means fragment-spread / unknown → full snap. */
      topKeys: Set<string>;
    }
  >;
  /**
   * How many entity nodes for each subschema+type have started this request.
   * First node skips try-reuse (cache empty); last node skips remember.
   */
  entityReuseNodeSeen?: Map<string, number>;
  /**
   * Objects produced by completed plan nodes, keyed by node id. Used for
   * plan-stamped {@link QueryPlanNode} `reuseFrom` copy
   * without hashing into {@link entityByRepHash}.
   */
  reuseProducersById?: Map<string, Array<Record<string, any>>>;
  /**
   * Direct backbone executor (`request.info` absent): final result is the wire
   * projection. Skip deep ExternalObject annotate/stamp on that path; entity
   * hash reuse stays on so request counts do not regress.
   */
  wireFinalResult?: boolean;
  /**
   * Lean-schedule lean wire execute: plain bag + one root stamp, identity unwrap
   * when alias-free, compiled flatten collect, lean entity merge. Set when the
   * plan allows in-place wire projection (and often when it cannot cross-node
   * reuse). All-thin lean schedules also force this on for federation plans
   * that still use plan-stamped reuseFrom; prefetch may keep a hash store.
   */
  leanWire?: boolean;
  /**
   * When true, {@link rememberEntityForReuse} skips the hash store except when
   * prefetch force-seeds it (reuseFrom / presence otherwise). Natural leanWire
   * and all-thin federation schedules set this.
   */
  leanSkipHashRemember?: boolean;
  /**
   * When set, finalize runs client projection once (execute/projection fusion)
   * so the executor does not walk the tree again or rebuild variable bags.
   */
  wireProjection?: {
    projection: ProjectionPlan;
    inPlace: boolean;
    /** Root-proxy path: keep local Island leaves for graphql-js. */
    preserveLocalRootLeaves: boolean;
  };
  /**
   * Subscription events: published envelope for projection resolveType /
   * function fields. Set on the event path before {@link finalizeRootResult}.
   */
  projectionExecutionRoot?: unknown;
  /**
   * Contextual nodes may shallow-fork a shared parent so distinct context groups
   * do not leak writes. Ordinary merges into the source must also reach every
   * fork, otherwise a race (fork before ordinary write) drops fields on one
   * response position.
   */
  entityForks?: WeakMap<Record<string, any>, Array<Record<string, any>>>;
  /**
   * Concrete `@resolveTo` nodes for the execution currently executing.
   * activeConcreteNode reads this list instead of a plan tree.
   */
  concreteNodes?: readonly QueryPlanNode[];
  /** From {@link QueryPlan.clientResponseKeys}. */
  clientResponseKeys?: ClientResponseKeys;
  /** Plan-time mutation root fields for publish suppression. */
  publishRootFields?: StitchPublishRootField[];
  finalizeRootFields?: StitchFinalizeRootField[];
  /**
   * Set when a non-null mutation root field fails. Remaining nodes (including
   * later mutation roots) are released without running — graphql-js /
   * classic stitching parity (no further side effects once data is null).
   */
  abortRemainingNodes?: boolean;
  /**
   * Shared-root Parallel recovery: expand whole-root errors onto selected
   * payload leaves. Ordinary root fetches keep errors at the root key.
   */
  expandRootErrorsToLeaves?: boolean;
}
