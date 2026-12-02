import {
  type FieldNode,
  type GraphQLEnumType,
  type GraphQLEnumValueConfig,
  type GraphQLFieldConfig,
  type GraphQLInputFieldConfig,
  type GraphQLInputObjectType,
  type GraphQLInterfaceType,
  type GraphQLNamedType,
  type GraphQLObjectType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import { type Subschema, type SubschemaConfig } from '@graphql-tools/delegate';
import { type IExecutableSchemaDefinition } from '@graphql-tools/schema';
import type { Maybe, TypeSource } from '@graphql-tools/utils';

export interface MergeTypeCandidate<TContext = Record<string, any>> {
  type: GraphQLNamedType;
  subschema?: GraphQLSchema | SubschemaConfig<any, any, any, TContext>;
  transformedSubschema?: Subschema<any, any, any, TContext>;
}

export interface MergeFieldConfigCandidate<TContext = Record<string, any>> {
  fieldConfig: GraphQLFieldConfig<any, TContext>;
  fieldName: string;
  type: GraphQLObjectType | GraphQLInterfaceType;
  subschema?: GraphQLSchema | SubschemaConfig<any, any, any, TContext>;
  transformedSubschema?: Subschema<any, any, any, TContext>;
}

export interface MergeInputFieldConfigCandidate<TContext = Record<string, any>> {
  inputFieldConfig: GraphQLInputFieldConfig;
  fieldName: string;
  type: GraphQLInputObjectType;
  subschema?: GraphQLSchema | SubschemaConfig<any, any, any, TContext>;
  transformedSubschema?: Subschema<any, any, any, TContext>;
}

export interface MergeEnumValueConfigCandidate<TContext = Record<string, any>> {
  enumValueConfig: GraphQLEnumValueConfig;
  enumValue: string;
  type: GraphQLEnumType;
  subschema?: GraphQLSchema | SubschemaConfig<any, any, any, TContext>;
  transformedSubschema?: Subschema<any, any, any, TContext>;
}

export type MergeTypeFilter<TContext = Record<string, any>> = (
  mergeTypeCandidates: Array<MergeTypeCandidate<TContext>>,
  typeName: string,
) => boolean;

export interface IStitchSchemasOptions<TContext = Record<string, any>> extends Omit<
  IExecutableSchemaDefinition<TContext>,
  'typeDefs'
> {
  subschemas?: Array<GraphQLSchema | SubschemaConfig<any, any, any, TContext>>;
  typeDefs?: TypeSource;
  types?: Array<GraphQLNamedType>;
  onTypeConflict?: OnTypeConflict<TContext>;
  /**
   * Should directive definitions from all subschemas be collected and included in the stitched schema.
   *
   * When false, custom directive definitions are excluded and their usages are stripped from all type
   * and field AST nodes.
   *
   * @default true
   */
  mergeDirectives?: boolean | undefined;
  mergeTypes?: boolean | Array<string> | MergeTypeFilter<TContext>;
  typeMergingOptions?: TypeMergingOptions<TContext>;
  subschemaConfigTransforms?: Array<SubschemaConfigTransform<TContext>>;
  /**
   * Transform the stitched schema immediately before backbone root proxies are
   * installed. Federation uses this to filter join internals and run its user
   * `onStitchedSchema` hook before the single attach.
   *
   * Replacements must keep `extensions.stitchingInfo`. When a returned schema
   * omits it, stitch restores the pre-hook metadata; callers that supply their
   * own stitchingInfo leave that value unchanged.
   */
  onStitchedSchema?(schema: GraphQLSchema): GraphQLSchema | void;
  /**
   * Progressive-override labels from the supergraph (incl. `percent(x)`).
   * Copied onto `extensions.stitchingInfo` — not written via `schemaExtensions`.
   */
  overrideLabels?: ReadonlySet<string> | readonly string[];
  /**
   * Standalone progressive-override handler. Copied onto `extensions.stitchingInfo`.
   * Sync `true` enables the label; promises are not awaited.
   */
  handleProgressiveOverride?: (label: string, context: any, info: GraphQLResolveInfo) => boolean;
  /**
   * Federation `@context` providers: context name -> type names that declare
   * that context. Copied onto `stitchingInfo.contextProviders`.
   */
  contextProviders?: Record<string, string[]>;
}

export type SubschemaConfigTransform<TContext = Record<string, any>> = (
  subschemaConfig: SubschemaConfig<any, any, any, TContext>,
) => SubschemaConfig<any, any, any, TContext> | Array<SubschemaConfig<any, any, any, TContext>>;

export interface TypeMergingOptions<TContext = Record<string, any>> {
  validationSettings?: ValidationSettings;
  validationScopes?: Record<string, ValidationSettings>;
  typeCandidateMerger?: (
    candidates: Array<MergeTypeCandidate<TContext>>,
  ) => MergeTypeCandidate<TContext>;
  typeDescriptionsMerger?: (candidates: Array<MergeTypeCandidate<TContext>>) => Maybe<string>;
  fieldConfigMerger?: (
    candidates: Array<MergeFieldConfigCandidate<TContext>>,
  ) => GraphQLFieldConfig<any, TContext>;
  inputFieldConfigMerger?: (
    candidates: Array<MergeInputFieldConfigCandidate<TContext>>,
  ) => GraphQLInputFieldConfig;
  enumValueConfigMerger?: (
    candidates: Array<MergeEnumValueConfigCandidate<TContext>>,
  ) => GraphQLEnumValueConfig;
  useNonNullableFieldOnConflict?: boolean;
}

export enum ValidationLevel {
  Error = 'error',
  Warn = 'warn',
  Off = 'off',
}

export interface ValidationSettings {
  validationLevel?: ValidationLevel;
  strictNullComparison?: boolean;
  proxiableScalars?: Record<string, Array<string>>;
}

export type OnTypeConflict<TContext = Record<string, any>> = (
  left: GraphQLNamedType,
  right: GraphQLNamedType,
  info?: {
    left: {
      subschema?: GraphQLSchema | SubschemaConfig<any, any, any, TContext>;
      transformedSubschema?: Subschema<any, any, any, TContext>;
    };
    right: {
      subschema?: GraphQLSchema | SubschemaConfig<any, any, any, TContext>;
      transformedSubschema?: Subschema<any, any, any, TContext>;
    };
  },
) => GraphQLNamedType;

declare module '@graphql-tools/utils' {
  interface IFieldResolverOptions<TSource = any, TContext = any, TArgs = any> {
    selectionSet?: string | ((node: FieldNode) => SelectionSetNode);
  }
}
