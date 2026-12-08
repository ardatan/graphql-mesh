import {
  GraphQLError,
  Kind,
  type ConstDirectiveNode,
  type DocumentNode,
  type ObjectTypeDefinitionNode,
  type ObjectTypeExtensionNode,
} from 'graphql';
import {
  batchFieldPathsFromJsonSelection,
  jsonSelectionReferencesOutsideQuotes,
} from '@graphql-mesh/json-selection';
import { constDirectiveArgsToJs } from './directive-utils.js';

const HTTP_METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

function httpMappingStrings(http: Record<string, unknown> | undefined): string[] {
  if (!http || typeof http !== 'object') {
    return [];
  }
  const out: string[] = [];
  for (const method of HTTP_METHODS) {
    const path = http[method];
    if (typeof path === 'string' && path.trim()) {
      out.push(path);
    }
  }
  if (typeof http.queryParams === 'string' && http.queryParams.trim()) {
    out.push(http.queryParams);
  }
  if (typeof http.body === 'string' && http.body.trim()) {
    out.push(http.body);
  }
  if (Array.isArray(http.headers)) {
    for (const h of http.headers) {
      if (h && typeof h === 'object' && typeof (h as any).value === 'string') {
        out.push(String((h as any).value));
      }
    }
  }
  return out;
}

function usesBatch(http: Record<string, unknown> | undefined): boolean {
  return httpMappingStrings(http).some(s => jsonSelectionReferencesOutsideQuotes(s, '$batch'));
}

function usesThis(http: Record<string, unknown> | undefined): boolean {
  return httpMappingStrings(http).some(s => jsonSelectionReferencesOutsideQuotes(s, '$this'));
}

function selectionIncludesKeyField(selection: string, fieldName: string): boolean {
  const re = new RegExp(`(?:^|[\\s{])${fieldName}\\b`);
  return re.test(selection);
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
  const keyPaths = new Set<string>();
  for (const mapping of httpMappingStrings(http)) {
    for (const path of batchFieldPathsFromJsonSelection(mapping)) {
      keyPaths.add(path);
    }
  }
  if (!keyPaths.size) {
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
  for (const path of keyPaths) {
    const head = path.split('.')[0]!;
    if (!selectionIncludesKeyField(selection, head)) {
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
  const maxSize = args.batch?.maxSize;
  if (maxSize != null && (!Number.isInteger(maxSize) || maxSize < 1)) {
    errors.push(
      new GraphQLError(`@connect on ${locationLabel} batch.maxSize must be a positive integer`, {
        nodes: directive,
        extensions: { code: 'CONNECT_BATCH_MAX_SIZE_INVALID' },
      }),
    );
  }
}

function objectTypeName(
  node: ObjectTypeDefinitionNode | ObjectTypeExtensionNode,
): string {
  return node.name.value;
}

/**
 * Composition-time Connect entity `$batch` rules (type-only, no `$this` mix,
 * keys in selection, positive maxSize).
 */
export function validateConnectBatchOnDocument(doc: DocumentNode, errors: GraphQLError[]): void {
  for (const def of doc.definitions) {
    if (
      def.kind === Kind.OBJECT_TYPE_DEFINITION ||
      def.kind === Kind.OBJECT_TYPE_EXTENSION
    ) {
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
