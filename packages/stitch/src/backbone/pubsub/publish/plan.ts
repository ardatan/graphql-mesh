import {
  getOperationAST,
  isAbstractType,
  Kind,
  TypeInfo,
  visit,
  visitWithTypeInfo,
  type DocumentNode,
  type FragmentDefinitionNode,
  type GraphQLField,
  type GraphQLSchema,
  type OperationDefinitionNode,
} from 'graphql';
import { getDirectiveExtensions } from '@graphql-tools/utils';
import type { QueryPlanPublish, QueryPlanPublishField } from '../../types.js';
import {
  buildPubSubEntityResolutionMap,
  buildPubSubPublishKeyHints,
  injectPubSubPublishKeyFields,
  PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
  PUBSUB_PUBLISH_TYPENAME_ALIAS,
  type InjectPubSubPublishKeysResult,
} from './keys.js';

/**
 * Context key for the execute-time publisher callback (fusion / Mesh sets this;
 * stitch never imports fusion).
 */
export const STITCH_PUBLISH_RESULT = Symbol.for('graphql-tools.stitch.publishResult');

/** Fallback when the caller context is frozen / non-extensible. */
const stitchPublishResultByContext = new WeakMap<object, StitchPublishResultFn>();

export type StitchPublishResultArgs = {
  schema: GraphQLSchema;
  /** Client-projected mutation data (completed scalars). */
  data: Record<string, unknown>;
  /**
   * Pre-strip clone with inject aliases for keyed stubs / topic materialize.
   * When absent, publishers fall back to {@link data}.
   */
  rawData?: Record<string, unknown>;
  publish: QueryPlanPublish;
  requestDocument: DocumentNode;
  operationName?: string | null;
  context: unknown;
  variableValues: Record<string, unknown>;
  /** Operation rootValue for root-field `@pubsubPublish` `$this`. */
  rootValue?: unknown;
};

export type StitchPublishResultFn = (args: StitchPublishResultArgs) => void | Promise<void>;

/**
 * Attach the publisher callback without requiring an extensible context.
 * Prefer the Symbol property; fall back to a WeakMap so frozen contexts and
 * class instances with private fields keep their original identity.
 */
export function setStitchPublishResult(context: object, fn: StitchPublishResultFn): void {
  try {
    Object.defineProperty(context, STITCH_PUBLISH_RESULT, {
      value: fn,
      enumerable: false,
      configurable: true,
      writable: true,
    });
  } catch {
    // Frozen / sealed / non-extensible: WeakMap still delivers the callback.
  }
  stitchPublishResultByContext.set(context, fn);
}

export function getStitchPublishResult(context: unknown): StitchPublishResultFn | undefined {
  if (context == null || typeof context !== 'object') {
    return undefined;
  }
  // Prefer WeakMap: set after Object.freeze still updates the map while the
  // frozen Symbol property keeps the earlier callback.
  const fromMap = stitchPublishResultByContext.get(context as object);
  if (typeof fromMap === 'function') {
    return fromMap;
  }
  const fromSymbol = (context as Record<symbol, unknown>)[STITCH_PUBLISH_RESULT];
  if (typeof fromSymbol === 'function') {
    return fromSymbol as StitchPublishResultFn;
  }
  return undefined;
}

function collectPublishFieldsForOperation(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
): QueryPlanPublishField[] {
  const fields: QueryPlanPublishField[] = [];
  const responsePath: string[] = [];
  const visitingFrags = new Set<string>();
  // Same fragment at the same response path expands once (diamond fan-in).
  // Distinct paths (a.publishProduct vs b.publishProduct) still both visit.
  const visitedFragAtPath = new Set<string>();
  // Mutable so nested fragment visits can swap TypeInfo without corrupting
  // the outer operation walk stack.
  let typeInfo = new TypeInfo(schema);

  // Visit the operation only. Expand fragment spreads at each spread site so
  // the same fragment under `a` and `b` records both response paths. Never
  // collect descriptors from standalone fragment definitions (empty path).
  const visitors = {
    Field: {
      enter(node: { alias?: { value: string }; name: { value: string } }) {
        const responseKey = node.alias?.value ?? node.name.value;
        responsePath.push(responseKey);
        const fieldDef = typeInfo.getFieldDef();
        if (!fieldDef || node.name.value.startsWith('__')) {
          return undefined;
        }
        const parentType = typeInfo.getParentType();
        if (!parentType) {
          return undefined;
        }
        const pushPubs = (def: GraphQLField<unknown, unknown>, parentTypeName: string) => {
          const publishes = getDirectiveExtensions<{
            pubsubPublish: { pubsubTopic?: string; selection?: string };
          }>(def)?.pubsubPublish;
          if (!publishes?.length) {
            return;
          }
          for (const pub of publishes) {
            if (!pub?.pubsubTopic) {
              continue;
            }
            fields.push({
              parentTypeName,
              fieldName: node.name.value,
              responsePath: [...responsePath],
              pubsubTopic: pub.pubsubTopic,
              selection: pub.selection,
            });
          }
        };
        pushPubs(fieldDef, parentType.name);
        // Interface/union selections: also collect `@pubsubPublish` on concrete
        // implementers (e.g. Product.notice selected through Node.notice).
        if (isAbstractType(parentType)) {
          for (const impl of schema.getPossibleTypes(parentType)) {
            const implField = impl.getFields()[node.name.value];
            if (!implField || implField === fieldDef) {
              continue;
            }
            pushPubs(implField, impl.name);
          }
        }
        return undefined;
      },
      leave() {
        responsePath.pop();
        return undefined;
      },
    },
    FragmentSpread: {
      enter(node: { name: { value: string } }) {
        const name = node.name.value;
        const frag = fragments[name];
        const pathKey = `${name}\0${responsePath.join('\0')}`;
        if (!frag || visitingFrags.has(name) || visitedFragAtPath.has(pathKey)) {
          return false;
        }
        visitedFragAtPath.add(pathKey);
        visitingFrags.add(name);
        const outerTypeInfo = typeInfo;
        typeInfo = new TypeInfo(schema);
        visit(frag, visitWithTypeInfo(typeInfo, visitors));
        typeInfo = outerTypeInfo;
        visitingFrags.delete(name);
        return false;
      },
    },
  };

  visit(operation, visitWithTypeInfo(typeInfo, visitors));

  return fields;
}

export type PrepareMutationPubSubPublishPlanResult = {
  /** Operation used for node planning (may include injected key selections). */
  planningOperation: OperationDefinitionNode;
  /** Fragments after optional document inject. */
  planningFragments: Record<string, FragmentDefinitionNode>;
  publish?: QueryPlanPublish;
};

/**
 * For mutation ops with `@pubsubPublish`, collect plan descriptors and inject
 * entity key selections into the planning operation. No-op for other ops.
 */
export function prepareMutationPubSubPublishPlan(
  schema: GraphQLSchema,
  operation: OperationDefinitionNode,
  fragments: Record<string, FragmentDefinitionNode>,
): PrepareMutationPubSubPublishPlanResult {
  if (operation.operation !== 'mutation') {
    return { planningOperation: operation, planningFragments: fragments };
  }

  const publishFields = collectPublishFieldsForOperation(schema, operation, fragments);
  if (!publishFields.length) {
    return { planningOperation: operation, planningFragments: fragments };
  }

  const entityResolutionMap = buildPubSubEntityResolutionMap(schema);
  const hints = buildPubSubPublishKeyHints(schema, entityResolutionMap);

  const document: DocumentNode = {
    kind: Kind.DOCUMENT,
    definitions: [operation, ...Object.values(fragments)],
  };

  let inject: InjectPubSubPublishKeysResult = {
    document,
    didInject: false,
    keyAliasPrefix: PUBSUB_PUBLISH_KEY_ALIAS_PREFIX,
    typenameAlias: PUBSUB_PUBLISH_TYPENAME_ALIAS,
  };

  if (hints.keyedReturnTypes.size || hints.extraFieldsByPublishField.size) {
    inject = injectPubSubPublishKeyFields(document, schema, hints, operation.name?.value);
  }

  let planningOperation = operation;
  let planningFragments = fragments;
  if (inject.didInject) {
    const nextOp = getOperationAST(inject.document, operation.name?.value);
    if (nextOp) {
      planningOperation = nextOp;
    }
    const nextFrags: Record<string, FragmentDefinitionNode> = Object.create(null);
    for (const def of inject.document.definitions) {
      if (def.kind === Kind.FRAGMENT_DEFINITION) {
        nextFrags[def.name.value] = def;
      }
    }
    planningFragments = nextFrags;
  }

  const publish: QueryPlanPublish = {
    fields: publishFields,
    keyAliasPrefix: inject.keyAliasPrefix,
    typenameAlias: inject.typenameAlias,
    didInjectKeys: inject.didInject,
  };

  return { planningOperation, planningFragments, publish };
}
