import {
  defaultFieldResolver,
  getNamedType,
  GraphQLError,
  isInterfaceType,
  isObjectType,
  isUnionType,
  type GraphQLField,
  type GraphQLInterfaceType,
  type GraphQLObjectType,
  type GraphQLOutputType,
  type GraphQLResolveInfo,
  type GraphQLSchema,
} from 'graphql';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import { getBucketKey, parseWindowMs, rateLimitCallCost } from './bucket-identity.js';
import type { RateLimitChargeReceipt, RateLimitLimiter } from './bucket-types.js';
import {
  rateLimitStateFromContext,
  responsePathFromInfo,
  type ExecutionStateHelpers,
  type RateLimitExecutionScope,
} from './execution-state.js';
import { resolveBucketIdentity } from './identity.js';
import { buildInterpolatorData } from './interpolation.js';
import type { RateLimitDirectiveArgs } from './options.js';
import { decideNestedPreflight, ruleUsesParent, selectRateLimitRule } from './rules.js';
import type { SelectionHelpers } from './selection.js';

export type RateLimitParentType = GraphQLObjectType | GraphQLInterfaceType;

type RateLimitRuleGetter = (
  schema: GraphQLSchema,
  type: RateLimitParentType,
  field: GraphQLField<unknown, unknown>,
) => RateLimitDirectiveArgs[] | undefined;

export function createNestedEnforcement(
  scope: RateLimitExecutionScope,
  state: ExecutionStateHelpers,
  selection: SelectionHelpers,
  checkRateLimit: RateLimitLimiter,
  getRateLimitRules: RateLimitRuleGetter,
  stateKey: symbol,
) {
  const stateFromContext = (context: unknown) => rateLimitStateFromContext(context, stateKey);
  const originalResolveTypes = scope.originalResolveTypes;
  const wrappedSchemas = new WeakSet<GraphQLSchema>();
  const {
    beginShareUse,
    contextOnlyShareKey,
    finishShareUse,
    memoizeResolvedType,
    noteShareReceipt,
    recordExecutedReturnedInterface,
    shareContextOnlyCheck,
  } = state;
  const {
    isAsyncIterable,
    materializeCompositeResult,
    listItemType,
    recordRuntimeObjectTypes,
    selectedInterfaceTypes,
    wrapNestedAsyncLists,
    wrapStreamedCompositeResult,
  } = selection;
  /**
   * Direct rules on every interface this object implements for `fieldName`.
   * Interface selections still consume these ceilings even when the concrete
   * field defines its own (possibly looser) rule.
   */
  function interfaceCeilingsForField(
    schema: GraphQLSchema,
    type: GraphQLObjectType,
    fieldName: string,
  ): Array<{ rules: RateLimitDirectiveArgs[]; bucketType: GraphQLInterfaceType }> {
    const ceilings: Array<{ rules: RateLimitDirectiveArgs[]; bucketType: GraphQLInterfaceType }> =
      [];
    for (const iface of type.getInterfaces()) {
      const ifaceField = iface.getFields()[fieldName];
      if (!ifaceField) {
        continue;
      }
      const rules = getRateLimitRules(schema, iface, ifaceField);
      if (rules) {
        ceilings.push({ rules, bucketType: iface });
      }
    }
    return ceilings;
  }

  /**
   * Primary ruleset for a field: concrete (or current type) wins; inherit from
   * an interface only when the concrete field has no rate-limit rules.
   *
   * `bucketType` is the type coordinate used in bucket keys: the concrete type
   * when rules are direct, or the interface when rules are inherited. Inherited
   * rules pool one quota across implementing types.
   *
   * When a concrete field has its own rules, interface rules are an extra
   * ceiling on interface selections (see `interfaceCeilingsForField`), not a
   * replacement that can loosen the interface cap.
   */
  function effectiveRateLimitRules(
    schema: GraphQLSchema,
    type: RateLimitParentType,
    field: GraphQLField<unknown, unknown>,
  ):
    | {
        rules: RateLimitDirectiveArgs[];
        bucketType: RateLimitParentType;
      }
    | undefined {
    const direct = getRateLimitRules(schema, type, field);
    if (direct) {
      return { rules: direct, bucketType: type };
    }
    if (!isObjectType(type)) {
      return undefined;
    }
    for (const iface of type.getInterfaces()) {
      const ifaceField = iface.getFields()[field.name];
      if (!ifaceField) {
        continue;
      }
      const inherited = getRateLimitRules(schema, iface, ifaceField);
      if (inherited) {
        return { rules: inherited, bucketType: iface };
      }
    }
    return undefined;
  }

  /**
   * Nested enforcement is required whenever the field has a rate-limit rule.
   * Type-conditioned fragments defer preflight, so the wrapper must still run.
   */
  /** True when a possible concrete type defines its own rule for this field. */
  function hasConcreteFieldRule(
    schema: GraphQLSchema,
    type: RateLimitParentType,
    fieldName: string,
  ): boolean {
    const objects = isObjectType(type) ? [type] : schema.getPossibleTypes(type);
    return objects.some(object => {
      const objectField = object.getFields()[fieldName];
      return objectField != null && getRateLimitRules(schema, object, objectField) != null;
    });
  }

  /**
   * True when resolve-time enforcement can still apply another ceiling.
   * Preflight must preview in that case so a later refusal does not leave
   * an earlier debit behind.
   */
  function needsCeilingPreview(
    schema: GraphQLSchema,
    type: RateLimitParentType,
    fieldName: string,
  ): boolean {
    const buckets = new Set<string>();
    const field = type.getFields()[fieldName];
    if (field && getRateLimitRules(schema, type, field)) {
      buckets.add(type.name);
    }
    const objects = isObjectType(type) ? [type] : schema.getPossibleTypes(type);
    for (const object of objects) {
      const objectField = object.getFields()[fieldName];
      if (objectField && getRateLimitRules(schema, object, objectField)) {
        buckets.add(object.name);
      }
      for (const iface of object.getInterfaces()) {
        const ifaceField = iface.getFields()[fieldName];
        if (ifaceField && getRateLimitRules(schema, iface, ifaceField)) {
          buckets.add(iface.name);
        }
      }
    }
    return buckets.size > 1;
  }

  function needsNestedEnforcement(
    schema: GraphQLSchema,
    type: GraphQLObjectType,
    field: GraphQLField<unknown, unknown>,
  ): boolean {
    if (effectiveRateLimitRules(schema, type, field)) {
      return true;
    }
    for (const iface of type.getInterfaces()) {
      const ifaceField = iface.getFields()[field.name];
      if (!ifaceField) {
        continue;
      }
      if (getRateLimitRules(schema, iface, ifaceField)) {
        return true;
      }
    }
    return false;
  }

  // Envelop calls onExecute with the schema that will run. onSchemaChange is not
  // guaranteed when the plugin is registered after the schema is already set.
  function wrapNestedRateLimitedFields(schema: GraphQLSchema) {
    if (wrappedSchemas.has(schema)) {
      return;
    }
    wrappedSchemas.add(schema);
    for (const type of Object.values(schema.getTypeMap())) {
      if ((isInterfaceType(type) || isUnionType(type)) && type.resolveType) {
        const originalResolveType = type.resolveType;
        originalResolveTypes.set(type, originalResolveType);
        type.resolveType = (value, context, info, abstractType) => {
          const invocation = stateFromContext(context);
          return memoizeResolvedType(
            invocation,
            responsePathFromInfo(info.path),
            abstractType.name,
            value,
            () =>
              originalResolveType(
                state.unwrapListOccurrence(invocation, value) as never,
                context,
                info,
                abstractType,
              ),
          );
        };
      }
      if (isObjectType(type) && type.isTypeOf) {
        const originalIsTypeOf = type.isTypeOf;
        type.isTypeOf = (value, context, info) =>
          originalIsTypeOf(
            state.unwrapListOccurrence(stateFromContext(context), value),
            context,
            info,
          );
      }
      if (!isObjectType(type) || type.name.startsWith('__')) {
        continue;
      }
      for (const field of Object.values(type.getFields())) {
        const enforce = needsNestedEnforcement(schema, type, field);
        const namedReturn = getNamedType(field.type);
        const returnsInterface = isInterfaceType(namedReturn);
        const returnsComposite =
          returnsInterface || isObjectType(namedReturn) || isUnionType(namedReturn);
        const originalResolve = field.resolve;
        field.resolve = async (parent, args, context, info) => {
          // Occurrence proxies stay internal. Application resolvers, including
          // private-field getters, receive the original source object.
          const invocation = stateFromContext(context);
          const source = state.unwrapListOccurrence(invocation, parent);
          // Root fields are checked before execution, where the parent is the
          // operation root value. Nested fields only know their parent here.
          if (enforce && info.path.prev != null) {
            const error = await enforceResolvedField(source, args, context, info);
            if (error) {
              throw error;
            }
          }
          const resolve = originalResolve ?? invocation?.fieldResolver ?? defaultFieldResolver;
          const result = await resolve(source, args, context, info);
          const responsePath = responsePathFromInfo(info.path);
          // Streamed lists stay lazy. Record each item when the executor pulls
          // it, and leave cancellation on the original iterator.
          if (returnsComposite && isAsyncIterable(result)) {
            if (returnsInterface || isObjectType(namedReturn) || isUnionType(namedReturn)) {
              recordExecutedReturnedInterface(invocation, field, responsePath, info.parentType);
            }
            return wrapStreamedCompositeResult(
              schema,
              field,
              result,
              responsePath,
              field.type,
              context,
              info,
            );
          }
          // Iterable lists are single-pass. Materialize before recording so the
          // executor still sees every item, including promised elements.
          const prepared = returnsComposite
            ? await materializeCompositeResult(field.type, result, context)
            : result;
          const exposed = returnsComposite
            ? wrapNestedAsyncLists(schema, field, prepared, responsePath, field.type, context, info)
            : prepared;
          if (returnsInterface || isObjectType(namedReturn) || isUnionType(namedReturn)) {
            recordExecutedReturnedInterface(invocation, field, responsePath, info.parentType);
          }
          if (returnsComposite) {
            const exposeItem = (
              item: unknown,
              path: ReadonlyArray<string | number>,
              type: GraphQLOutputType,
            ): unknown => {
              if (item != null && typeof (item as { then?: unknown }).then === 'function') {
                const pending = Promise.resolve(item).then(value => exposeItem(value, path, type));
                pending.catch(() => undefined);
                return pending;
              }
              if (Array.isArray(item)) {
                const itemType = listItemType(type);
                return item.map((child, index) => exposeItem(child, [...path, index], itemType));
              }
              const pending = recordRuntimeObjectTypes(
                schema,
                field,
                item,
                path,
                context,
                info,
                type,
              ).then(() => item);
              pending.catch(() => undefined);
              return pending;
            };
            if (Array.isArray(exposed)) {
              return (exposed as unknown[]).map((item, index) =>
                exposeItem(item, [...responsePath, index], listItemType(field.type)),
              );
            }
            await recordRuntimeObjectTypes(schema, field, exposed, responsePath, context, info);
          }
          return exposed;
        };
      }
    }
  }

  function runtimeParentType(
    schema: GraphQLSchema,
    info: GraphQLResolveInfo,
    parent: unknown,
  ): RateLimitParentType {
    if (isObjectType(info.parentType)) {
      return info.parentType;
    }
    // Interface / union selections keep the abstract parentType; prefer runtime.
    const typename =
      parent != null &&
      typeof parent === 'object' &&
      typeof (parent as { __typename?: unknown }).__typename === 'string'
        ? (parent as { __typename: string }).__typename
        : undefined;
    if (typename) {
      const runtime = schema.getType(typename);
      if (isObjectType(runtime)) {
        return runtime;
      }
    }
    return info.parentType as RateLimitParentType;
  }

  function rulesForResolvedField(
    schema: GraphQLSchema,
    info: GraphQLResolveInfo,
    parent: unknown,
  ):
    | {
        field: GraphQLField<unknown, unknown>;
        rules: RateLimitDirectiveArgs[];
        type: RateLimitParentType;
        bucketType: RateLimitParentType;
      }
    | undefined {
    const type = runtimeParentType(schema, info, parent);
    const field = type.getFields()[info.fieldName];
    if (!field) {
      return undefined;
    }
    const effective = effectiveRateLimitRules(schema, type, field);
    return effective
      ? { field, rules: effective.rules, type, bucketType: effective.bucketType }
      : undefined;
  }

  function responsePathFromInfo(path: GraphQLResolveInfo['path']): Array<string | number> {
    const parts: Array<string | number> = [];
    let current: GraphQLResolveInfo['path'] | undefined = path;
    while (current) {
      parts.push(current.key);
      current = current.prev;
    }
    return parts.reverse();
  }

  async function enforceResolvedField(
    parent: unknown,
    fieldArgs: Record<string, unknown>,
    context: unknown,
    info: GraphQLResolveInfo,
  ): Promise<GraphQLError | undefined> {
    const resolved = rulesForResolvedField(info.schema, info, parent);
    if (!resolved) {
      return undefined;
    }
    // Inherited interface rules apply only when this occurrence selected the
    // field through an interface. A concrete return must not pick up a quota
    // recorded from an inactive branch.
    if (
      isObjectType(resolved.type) &&
      isInterfaceType(resolved.bucketType) &&
      selectedInterfaceTypes(info, resolved.type, context).length === 0
    ) {
      return undefined;
    }
    const interpolationType = isInterfaceType(resolved.bucketType)
      ? resolved.bucketType
      : resolved.type;
    const interpolationField = interpolationType.getFields()[info.fieldName] ?? resolved.field;
    const withoutParent = buildInterpolatorData(context, fieldArgs, {
      type: interpolationType,
      field: interpolationField,
    });
    const preflight = decideNestedPreflight(resolved.rules, context, fieldArgs, withoutParent);
    const data = buildInterpolatorData(context, fieldArgs, {
      root: parent,
      type: interpolationType,
      field: interpolationField,
    });
    // Select against the runtime parent type. Concrete skip/none must not drop
    // an interface ceiling on the same selection.
    const options =
      preflight.kind === 'none'
        ? undefined
        : preflight.kind === 'defer'
          ? selectRateLimitRule(resolved.rules, context, fieldArgs, data)
          : preflight.rule;
    // Bucket coordinate: interface name when rules are inherited, else runtime type.
    const fieldName = `${resolved.bucketType.name}.${info.fieldName}`;
    const responsePath = responsePathFromInfo(info.path);
    const begunShared = new Set<string>();
    let sharedSettled = false;
    const finishBegun = async (succeeded: boolean) => {
      if (sharedSettled) {
        return;
      }
      sharedSettled = true;
      for (const key of begunShared) {
        try {
          const receipt = finishShareUse(stateFromContext(context), key, succeeded) as
            RateLimitChargeReceipt | undefined;
          if (receipt) {
            try {
              await checkRateLimit.refund(receipt);
            } catch (error) {
              (receipt as RateLimitChargeReceipt).refundFailed = true;
              throw error;
            }
          }
        } catch {
          // Keep settling the other shared keys if one refund fails.
        }
      }
      begunShared.clear();
    };
    const enforceOne = async (
      ceilingFieldName: string,
      ceilingOptions: RateLimitDirectiveArgs,
      ceilingData: Record<string, unknown>,
      readOnly = false,
      onCharge?: (receipt: RateLimitChargeReceipt) => void,
    ): Promise<GraphQLError | undefined> => {
      const ceilingIdentity = resolveBucketIdentity(
        ceilingOptions,
        context,
        fieldArgs,
        ceilingData,
      );
      const ceilingCost = rateLimitCallCost(fieldArgs, ceilingOptions.arrayLengthField);
      const ceilingMessage = String(
        stringInterpolator.parse(
          ceilingOptions.message ?? `Rate limit of "${ceilingFieldName}" exceeded`,
          ceilingData,
        ),
      );
      const runCheck = async (
        readOnly = false,
        onCharge?: (receipt: RateLimitChargeReceipt) => void,
      ): Promise<GraphQLError | undefined> => {
        const error = await checkRateLimit(
          ceilingFieldName,
          { args: fieldArgs, context: ceilingIdentity.identifier },
          {
            ...ceilingOptions,
            max: Number(ceilingOptions.max),
            identityArgs: ceilingIdentity.identityArgs,
            message: ceilingMessage,
            readOnly,
            onCharge,
            executionContext: context,
          },
        );
        if (!error) {
          return undefined;
        }
        return new GraphQLError(error, {
          nodes: info.fieldNodes,
          path: responsePath,
          extensions: {
            http: {
              status: 429,
              ...(ceilingOptions.window
                ? { headers: { 'Retry-After': ceilingOptions.window } }
                : {}),
            },
          },
        });
      };
      if (!ruleUsesParent(ceilingOptions)) {
        const shareKey = contextOnlyShareKey(
          ceilingFieldName,
          getBucketKey(
            ceilingFieldName,
            ceilingIdentity.identifier,
            fieldArgs,
            ceilingIdentity.identityArgs,
            parseWindowMs(ceilingOptions.window),
          ),
          ceilingCost,
          responsePath,
          ceilingOptions.max,
        );
        if (readOnly) {
          const sharedState = stateFromContext(context);
          const denied = sharedState?.denied.get(shareKey);
          if (denied) {
            return new GraphQLError(denied.message, {
              nodes: info.fieldNodes,
              path: responsePath,
              extensions: denied.extensions,
            });
          }
          if (sharedState?.admitted.has(shareKey)) {
            return undefined;
          }
          return runCheck(true);
        }
        const sharedState = stateFromContext(context);
        beginShareUse(sharedState, shareKey);
        begunShared.add(shareKey);
        const shared = await shareContextOnlyCheck(sharedState, shareKey, () =>
          runCheck(false, receipt => {
            noteShareReceipt(sharedState, shareKey, receipt);
            onCharge?.(receipt);
          }),
        );
        if (shared) {
          return new GraphQLError(shared.message, {
            nodes: info.fieldNodes,
            path: responsePath,
            extensions: shared.extensions,
          });
        }
        return undefined;
      }
      return runCheck(readOnly, onCharge);
    };

    // Interface selections still consume the interface quota. A concrete rule
    // is an extra ceiling, not a way to loosen that cap. Detect the interface
    // from the declared selection path: runtime parentType is the object type.
    const pending: Array<{
      fieldName: string;
      options: RateLimitDirectiveArgs;
      data: Record<string, unknown>;
    }> = [];
    const selectedInterfaces = isObjectType(resolved.type)
      ? selectedInterfaceTypes(info, resolved.type, context)
      : [];
    if (selectedInterfaces.length > 0 && isObjectType(resolved.type)) {
      const selectedNames = new Set(selectedInterfaces.map(iface => iface.name));
      for (const ceiling of interfaceCeilingsForField(info.schema, resolved.type, info.fieldName)) {
        if (!selectedNames.has(ceiling.bucketType.name)) {
          continue;
        }
        if (ceiling.bucketType.name === resolved.bucketType.name) {
          continue;
        }
        const ifaceField = ceiling.bucketType.getFields()[info.fieldName];
        if (!ifaceField) {
          continue;
        }
        const ifaceWithoutParent = buildInterpolatorData(context, fieldArgs, {
          type: ceiling.bucketType,
          field: ifaceField,
        });
        const ifacePreflight = decideNestedPreflight(
          ceiling.rules,
          context,
          fieldArgs,
          ifaceWithoutParent,
        );
        if (ifacePreflight.kind === 'none') {
          continue;
        }
        const ifaceData = buildInterpolatorData(context, fieldArgs, {
          root: parent,
          type: ceiling.bucketType,
          field: ifaceField,
        });
        const ifaceOptions =
          ifacePreflight.kind === 'defer'
            ? selectRateLimitRule(ceiling.rules, context, fieldArgs, ifaceData)
            : ifacePreflight.rule;
        if (!ifaceOptions) {
          continue;
        }
        pending.push({
          fieldName: `${ceiling.bucketType.name}.${info.fieldName}`,
          options: ifaceOptions,
          data: ifaceData,
        });
      }
    }

    if (options) {
      pending.push({ fieldName, options, data });
    }
    let sharedSucceeded = false;
    const receipts: RateLimitChargeReceipt[] = [];
    const refundReceipts = async () => {
      for (const receipt of receipts) {
        try {
          await checkRateLimit.refund(receipt);
        } catch {
          receipt.refundFailed = true;
          // Keep refunding the other debits even if one cache write fails.
        }
      }
      receipts.length = 0;
    };
    try {
      // One ceiling keeps the consuming check, including rejected-attempt writes.
      if (pending.length === 1) {
        const only = pending[0]!;
        const error = await enforceOne(only.fieldName, only.options, only.data, false);
        sharedSucceeded = !error;
        return error;
      }
      // Check every applicable ceiling before charging any of them. A later
      // refusal must not leave an earlier interface debit behind.
      for (const ceiling of pending) {
        const preview = await enforceOne(ceiling.fieldName, ceiling.options, ceiling.data, true);
        if (preview) {
          // Record the rejection on the bucket that refused. Earlier ceilings
          // stay uncharged. If capacity returned between preview and this write,
          // the unexpected admit is settled below: refund only when no sibling
          // still needs the charge, and drop the cached admission then.
          await enforceOne(
            ceiling.fieldName,
            ceiling.options,
            ceiling.data,
            false,
            ruleUsesParent(ceiling.options)
              ? receipt => {
                  receipts.push(receipt);
                }
              : undefined,
          );
          // A refused preview still returns 429. If the accounting write
          // admitted a parent-dependent ceiling, undo that debit.
          await refundReceipts();
          return preview;
        }
      }
      for (const ceiling of pending) {
        const error = await enforceOne(
          ceiling.fieldName,
          ceiling.options,
          ceiling.data,
          false,
          ruleUsesParent(ceiling.options)
            ? receipt => {
                receipts.push(receipt);
              }
            : undefined,
        );
        if (error) {
          await refundReceipts();
          // Finish only keys this item began. A later shared ceiling may already
          // be in use by another list item.
          return error;
        }
      }
      sharedSucceeded = true;
      return undefined;
    } catch (error) {
      // A thrown cache failure must undo earlier debits the same way a 429 does.
      await refundReceipts();
      throw error;
    } finally {
      await finishBegun(sharedSucceeded);
    }
  }

  return {
    effectiveRateLimitRules,
    hasConcreteFieldRule,
    needsCeilingPreview,
    wrapNestedRateLimitedFields,
  };
}
