import {
  getNamedType,
  isAbstractType,
  isInterfaceType,
  isObjectType,
  type GraphQLSchema,
  type SelectionSetNode,
} from 'graphql';
import type { PubSubDirectiveArgs } from '@graphql-mesh/json-selection';
import { type PubSubEntityResolutionMap } from '@graphql-tools/stitch';
import { getDirectiveExtensions } from '@graphql-tools/utils';

export type PubsubPublishMetadata = PubSubDirectiveArgs & {
  entityInfo?: Record<string, SelectionSetNode>;
  /** Concrete `__typename` -> keys when the publish field returns an abstract type. */
  entityInfoByTypename?: Map<string, Record<string, SelectionSetNode>>;
};

export type PubSubLike = {
  publish: (topic: string, payload: unknown) => void | Promise<void>;
};

/**
 * Collect `@pubsubPublish` fields. Optional `entityResolutionMap` attaches
 * key selection sets (router query-plan path) for publish hydration.
 */
export function getPubsubPublishMetadata(
  schema: GraphQLSchema,
  entityResolutionMap:
    PubSubEntityResolutionMap | Map<string, Record<string, SelectionSetNode>> = new Map(),
) {
  const pubsubPublishMetadataMap: Map<string, Map<string, PubsubPublishMetadata>> = new Map();
  for (const typeName in schema.getTypeMap()) {
    const type = schema.getType(typeName);
    if (type == null || !('getFields' in type)) {
      continue;
    }
    const fields = type.getFields();
    for (const fieldName in fields) {
      const fieldDef = fields[fieldName];
      if (!fieldDef) {
        continue;
      }
      const pubsubPublishes = getDirectiveExtensions<{
        pubsubPublish: PubSubDirectiveArgs;
      }>(fieldDef)?.pubsubPublish;
      if (!pubsubPublishes?.length) {
        continue;
      }
      for (const { pubsubTopic, selection } of pubsubPublishes) {
        if (!pubsubTopic) {
          continue;
        }
        let typeMap = pubsubPublishMetadataMap.get(typeName);
        if (!typeMap) {
          typeMap = new Map<string, PubsubPublishMetadata>();
          pubsubPublishMetadataMap.set(typeName, typeMap);
        }
        const returnType = getNamedType(fieldDef.type);
        const entityInfo = entityResolutionMap.get(returnType.name);
        let entityInfoByTypename: Map<string, Record<string, SelectionSetNode>> | undefined;
        if (isAbstractType(returnType)) {
          entityInfoByTypename = new Map();
          for (const concrete of schema.getPossibleTypes(returnType)) {
            const concreteInfo = entityResolutionMap.get(concrete.name);
            if (concreteInfo && Object.keys(concreteInfo).length) {
              entityInfoByTypename.set(concrete.name, concreteInfo);
            }
          }
          if (!entityInfoByTypename.size) {
            entityInfoByTypename = undefined;
          }
        }
        typeMap.set(fieldName, { pubsubTopic, selection, entityInfo, entityInfoByTypename });
      }
    }
  }
  return pubsubPublishMetadataMap;
}

/** True when publish needs coerced field args (`$args` in topic or selection). */
export function publishNeedsFieldArgs(meta: PubsubPublishMetadata): boolean {
  if (meta.selection != null && meta.selection !== '') {
    return true;
  }
  return /\$args\b/.test(meta.pubsubTopic);
}

export function metadataNeedsFieldArgs(
  metadata: Map<string, Map<string, PubsubPublishMetadata>>,
): boolean {
  for (const fieldsMap of metadata.values()) {
    for (const meta of fieldsMap.values()) {
      if (publishNeedsFieldArgs(meta)) {
        return true;
      }
    }
  }
  return false;
}
