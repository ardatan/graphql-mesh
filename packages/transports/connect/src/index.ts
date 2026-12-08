import { createDefaultExecutor, type Transport } from '@graphql-mesh/transport-common';
import {
  assertSupportedMeshSpecOnSchema,
  MESH_SUPPORTED_SPEC_VERSIONS,
  validateMeshDirectives,
} from '@graphql-mesh/utils';
import { processDirectives, type ProcessDirectiveArgs } from './directives/process.js';

/**
 * Options for connect subgraphs (OpenAPI / JSON Schema / RAML / OData / SOAP).
 * Loaders stamp `@transport(options:)` only when these are needed; bare connect
 * omits transport (Gateway infers). Also accepted via `processDirectives` args.
 *
 * @example
 * ```ts
 * // timeout + queryStringOptions + config reach `@connect` via processDirectives.
 * // Prefer baking static query params into `@source` / field mappings; see `queryParams`.
 * {
 *   timeout: 30_000,
 *   queryStringOptions: { arrayFormat: 'repeat' },
 *   config: { tenant: 'acme' },
 * }
 * ```
 */
export interface ConnectTransportOptions {
  /**
   * HTTP request timeout in milliseconds. Applied as `AbortSignal.timeout` on
   * `@connect` fetches when set; omitted means no transport-level timeout.
   *
   * @example 30_000
   */
  timeout?: number;
  /**
   * Present on `@transport(options:)`, but not forwarded into `@connect`
   * resolvers by processDirectives today. Put static / interpolated query
   * params on `@source` or per-field `@connect` mappings instead.
   */
  queryParams?: Record<string, string>;
  /**
   * `qs` stringify options for form-urlencoded bodies and query strings
   * (`arrayFormat`, `allowDots`, ...). Field-level options can still override.
   *
   * @example { arrayFormat: 'brackets', allowDots: true }
   */
  queryStringOptions?: any;
  /**
   * Arbitrary map exposed as `$config` in Connect HTTP templates and JSON Selection.
   * Use `$config.tenant` (with the `$`); bare `config.tenant` reads a response-body
   * field named `config`, not this map. Read from `transportEntry.options.config`.
   * Prefer the runtime transport entry for secrets — `@transport(options: { config })`
   * literals are serialized into composed supergraph SDL.
   *
   * @example { tenant: 'acme' }
   */
  config?: Record<string, any>;
}

const transport: Transport<ConnectTransportOptions> = {
  getSubgraphExecutor({ transportEntry, subgraph, fetch, log }) {
    // Mesh `@link` / directives on connect subgraphs (core, not a protocol URL).
    assertSupportedMeshSpecOnSchema(subgraph, {
      name: 'core',
      supportedVersions: MESH_SUPPORTED_SPEC_VERSIONS,
      required: false, // unified-graph extract may omit @link; validate version when present
      consumer: '@graphql-mesh/transport-connect',
    });
    validateMeshDirectives(subgraph, {
      consumer: '@graphql-mesh/transport-connect',
      soft: true,
    });
    const processDirectiveOpts: ProcessDirectiveArgs = {
      globalFetch: fetch,
      log,
      ...transportEntry.options,
    };
    const processedSchema = processDirectives(subgraph, processDirectiveOpts);
    const executor = createDefaultExecutor(processedSchema);
    return executor;
  },
};

export default transport;
export { processDirectives } from './directives/process.js';
export type { ProcessDirectiveArgs } from './directives/process.js';
export { processScalarType } from './directives/scalars.js';
export {
  BatchSettingsInput,
  CONNECT_LINK_URL,
  ConnectDirective,
  ConnectorErrorsInput,
  ConnectHTTPInput,
  FEDERATION_LINK_URL,
  HTTPHeaderMappingInput,
  JSONSelectionScalar,
  LinkDirective,
  SourceDirective,
  SourceHTTPInput,
  URLPathTemplateScalar,
} from './directives/federationConnectDirectives.js';
