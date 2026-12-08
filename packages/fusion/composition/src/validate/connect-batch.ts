import {
  GraphQLError,
  Kind,
  type ConstDirectiveNode,
  type DocumentNode,
  type ObjectTypeDefinitionNode,
  type ObjectTypeExtensionNode,
} from 'graphql';
import {
  batchFieldPathsFromConnectHttp,
  connectHttpMappingReferencesVar,
  preferBatchLeafPaths,
  selectionIncludesOutputPath,
  validateBatchMaxSize,
} from '@graphql-mesh/json-selection';
import { canonicalizeAliasedConnect } from '../prepare-connectors-for-guild.js';
import { constDirectiveArgsToJs } from './directive-utils.js';

function usesBatch(http: Record<string, unknown> | undefined): boolean {
  return connectHttpMappingReferencesVar(http, '$batch');
}

function usesThis(http: Record<string, unknown> | undefined): boolean {
  return connectHttpMappingReferencesVar(http, '$this');
}

function validateConnectDirective(
  directive: ConstDirectiveNode,
  locationLabel: string,
  onType: boolean,
  errors: GraphQLError[],
): void {
  if (directive.name.value !== 'connect') {
    return;
  }
  const args = constDirectiveArgsToJs(directive) as {
    http?: Record<string, unknown>;
    selection?: string;
    batch?: { maxSize?: number };
  };
  const http = args.http;
  const hasBatch = usesBatch(http);
  if (!hasBatch) {
    if (args.batch?.maxSize != null) {
      errors.push(
        new GraphQLError(
          `@connect on ${locationLabel} sets batch.maxSize without using $batch in http mappings`,
          {
            nodes: directive,
            extensions: { code: 'CONNECT_BATCH_WITHOUT_BATCH_VAR' },
          },
        ),
      );
    }
    return;
  }
  if (!onType) {
    errors.push(
      new GraphQLError(
        `@connect on ${locationLabel} uses $batch but $batch is only valid on type-level @connect`,
        {
          nodes: directive,
          extensions: { code: 'CONNECT_BATCH_ON_FIELD' },
        },
      ),
    );
    return;
  }
  if (usesThis(http)) {
    errors.push(
      new GraphQLError(
        `@connect on ${locationLabel} uses both $batch and $this, which is not allowed`,
        {
          nodes: directive,
          extensions: { code: 'CONNECT_BATCH_AND_THIS' },
        },
      ),
    );
  }
  const leafKeyPaths = preferBatchLeafPaths(batchFieldPathsFromConnectHttp(http));
  if (!leafKeyPaths.length) {
    errors.push(
      new GraphQLError(
        `@connect on ${locationLabel} uses $batch without a scalar key path (e.g. $batch.id)`,
        {
          nodes: directive,
          extensions: { code: 'CONNECT_BATCH_KEY_MISSING' },
        },
      ),
    );
  }
  const selection = typeof args.selection === 'string' ? args.selection : '';
  for (const path of leafKeyPaths) {
    if (!selectionIncludesOutputPath(selection, path)) {
      errors.push(
        new GraphQLError(
          `@connect on ${locationLabel} batch key "${path}" is not reflected in selection`,
          {
            nodes: directive,
            extensions: { code: 'CONNECT_BATCH_KEY_NOT_IN_SELECTION' },
          },
        ),
      );
    }
  }
  const maxSizeError = validateBatchMaxSize(args.batch?.maxSize);
  if (maxSizeError) {
    errors.push(
      new GraphQLError(`@connect on ${locationLabel} ${maxSizeError}`, {
        nodes: directive,
        extensions: { code: 'CONNECT_BATCH_MAX_SIZE_INVALID' },
      }),
    );
  }
}

function objectTypeName(node: ObjectTypeDefinitionNode | ObjectTypeExtensionNode): string {
  return node.name.value;
}

/**
 * Composition-time Connect entity `$batch` rules (type-only, no `$this` mix,
 * keys in selection, positive maxSize).
 * Aliased imports (`@apiConnect`) are canonicalized first so validation matches
 * runtime after `prepareConnectorsBeforeGuild`.
 */
export function validateConnectBatchOnDocument(doc: DocumentNode, errors: GraphQLError[]): void {
  const canonical = canonicalizeAliasedConnect(doc);
  for (const def of canonical.definitions) {
    if (def.kind === Kind.OBJECT_TYPE_DEFINITION || def.kind === Kind.OBJECT_TYPE_EXTENSION) {
      const typeName = objectTypeName(def);
      for (const directive of def.directives || []) {
        validateConnectDirective(directive, `type ${typeName}`, true, errors);
      }
      for (const field of def.fields || []) {
        const label = `${typeName}.${field.name.value}`;
        for (const directive of field.directives || []) {
          validateConnectDirective(directive, label, false, errors);
        }
      }
    }
  }
}
