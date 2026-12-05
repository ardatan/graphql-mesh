import { parse, type GraphQLError } from 'graphql';
import type { ServiceDefinition } from '@theguild/federation-composition';
import { validateFederationLookupOnDocument } from './federation-lookup-document.js';
import {
  assertNoPackedSchemaDirectives,
  assertValidTransportArgs,
  validateMeshDirectivesOnDocument,
} from './subgraph-directives.js';
import { ensureMeshDirectiveCompanionScalars, validateSupergraphSdl } from './supergraph.js';

export {
  assertNoPackedSchemaDirectives,
  assertValidTransportArgs,
  ensureMeshDirectiveCompanionScalars,
  validateSupergraphSdl,
};

/**
 * Shared pre-composition validation for annotated subgraphs used by both
 * Mesh compose and Hive external composition before federation composition
 * or join-directive rewriting runs.
 *
 * Checks:
 * - Removed packed `@extraSchemaDefinitionDirective` inputs (throws with
 *   `REMOVED_PACKED_SCHEMA_DIRECTIVE`)
 * - Mesh `@link` spec URLs and supported versions
 * - PubSub directives (`@pubsubOperation`, `@pubsubPublish`) imported from
 *   `pubsub/v0.1` rather than `core/v0.1`, and requiring a `pubsub` `@link`
 * - Mesh `@transport` SCHEMA-only placement (without rejecting user-defined
 *   non-SCHEMA `@transport` directives)
 * - Mesh `@hoist(pathConfig:)` array shape
 * - Federation Spec draft `@lookup`, `@is`, and `@internal` rules
 */
export function validateAnnotatedSubgraphs(
  annotatedSubgraphs: ServiceDefinition[],
): GraphQLError[] {
  const errors: GraphQLError[] = [];

  for (const subgraph of annotatedSubgraphs) {
    const doc =
      typeof subgraph.typeDefs === 'string'
        ? parse(subgraph.typeDefs, { noLocation: true })
        : subgraph.typeDefs;

    assertNoPackedSchemaDirectives(subgraph.name, doc);
    validateMeshDirectivesOnDocument(subgraph.name, doc, errors);
    validateFederationLookupOnDocument(doc, errors);
  }

  return errors;
}
