import type {
  FieldNode,
  GraphQLField,
  GraphQLLeafType,
  GraphQLNamedType,
  GraphQLObjectType,
  GraphQLOutputType,
  GraphQLSchema,
} from 'graphql';
import type { ClientResponseKeys } from '../../clientResponseKeys.js';
import type { StitchRunIf } from '../../types.js';

/** Named-type classification stamped at plan time (avoids execute `isXType`). */
export type ProjectionTypeKind = 'leaf' | 'enum' | 'object' | 'interface' | 'union' | 'unknown';

/**
 * Output-type shape for one field, including list/non-null wrappers.
 * `listItemNullable[i]` is whether the item at list depth `i` may be null.
 */
export type ProjectionFieldTypeMeta = {
  namedTypeName?: string;
  typeKind: ProjectionTypeKind;
  /** True when the outermost wrapper is non-null (`T!` / `[T]!` / …). */
  isNonNull: boolean;
  /** Per list depth: true when that level's item type is nullable. */
  listItemNullable: readonly boolean[];
  /** Declared GraphQL output type (serialize / args / resolveInfo). */
  outputType?: GraphQLOutputType;
  /** Field config when the parent type owned this field. */
  fieldConfig?: GraphQLField<any, any> | null;
  /** Leaf/enum type for serialize when `typeKind` is leaf/enum. */
  leafType?: GraphQLLeafType;
  /** Concrete possible type names when `typeKind` is interface/union. */
  possibleTypeNames?: readonly string[];
  /** Abstract named type when projecting interface-object fallbacks. */
  abstractType?: GraphQLNamedType;
  /**
   * True when projection may call `resolveType` or `isTypeOf` for this field.
   * Those callbacks receive the response path, so a no-path first pass must
   * re-project with paths before invoking them.
   */
  callbackPath?: boolean;
};

/**
 * One selection in a projection collect execution for a concrete (or abstract
 * interface-object) parent type. Interpreted at walk time with skip/include
 * gates and fragment-visit tracking (CollectFields semantics).
 */
export type ProjectionSel =
  | {
      kind: 'field';
      /** Path `@skip`/`@include` as runIf; missing means always. */
      gate?: StitchRunIf;
      /** Name the client gets. */
      responseKey: string;
      /** Name the value is stored under during execute. */
      sourceKey: string;
      fieldName: string;
      fieldNode: FieldNode;
      meta: ProjectionFieldTypeMeta;
      /**
       * Nested collect selections keyed by concrete runtime type name.
       * Present when the field returns a composite (object/interface/union).
       */
      childrenByType?: Record<string, ProjectionObjectPlan>;
      /**
       * Interface-object / typeless-abstract collect execution for the abstract
       * return type itself (federation `@interfaceObject` path).
       */
      abstractChildren?: ProjectionObjectPlan;
    }
  | {
      kind: 'fragment';
      gate?: StitchRunIf;
      /** Set for fragment spreads so CollectFields visit-once applies. */
      fragName?: string;
      /**
       * On abstract (interface-object) plans: concrete type condition that must
       * match runtime `__typename` (or subtype) before nested selections apply.
       */
      abstractTypeCondition?: string;
      selections: ProjectionSel[];
    };

/** Collect execution for one parent type (concrete object or abstract bag). */
export type ProjectionObjectPlan = {
  typeName: string;
  /** GraphQL object type when this plan is for a concrete object. */
  objectType?: GraphQLObjectType;
  selections: ProjectionSel[];
  /**
   * When true, no variable `@skip`/`@include` appears under this plan, so
   * {@link fields} is the stable CollectFields result.
   */
  stable?: boolean;
  /** Pre-collected fields when {@link stable} (walk skips the interpreter). */
  fields?: ProjectionCollectedField[];
};

/** One response key after CollectFields merge (stable or runtime-collected). */
export type ProjectionCollectedField = {
  responseKey: string;
  sourceKey: string;
  fieldName: string;
  fieldNodes: FieldNode[];
  meta: ProjectionFieldTypeMeta;
  childrenByType?: Record<string, ProjectionObjectPlan>;
  abstractChildren?: ProjectionObjectPlan;
};

/** Plan-attached response projection for one operation. */
export type ProjectionPlan = {
  schema: GraphQLSchema;
  root: ProjectionObjectPlan;
  clientResponseKeys?: ClientResponseKeys;
};
