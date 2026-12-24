import { type Logger } from '@graphql-hive/logger';
import { process } from '@graphql-mesh/cross-helpers';
import { stringInterpolator } from '@graphql-mesh/string-interpolation';
import type { MeshFetch } from '@graphql-mesh/types';
import { defaultImportFn, readFileOrUrl } from '@graphql-mesh/utils';
import { handleMaybePromise } from '@whatwg-node/promise-helpers';
import { SOAPLoader, type SOAPHeaders } from './SOAPLoader.js';

export * from './SOAPLoader.js';
export type * from './types.js';
export * from './connectEmit.js';
// SOAP WSDL subgraphs emit `@connect` / `@source` - Hive executes via transport-connect.
export {
  CONNECT_LINK_URL,
  ConnectDirective,
  LinkDirective,
  SourceDirective,
  processDirectives,
} from '@graphql-mesh/transport-connect';
export { default as getSubgraphExecutor } from '@graphql-mesh/transport-connect';

/**
 * Options for {@link loadSOAPSubgraph}.
 * Loads a WSDL and emits `@connect` / `@source` mappings (executed by transport-connect).
 *
 * @example
 * ```ts
 * import { loadSOAPSubgraph } from '@omnigraph/soap';
 *
 * loadSOAPSubgraph('weather', {
 *   source: './weather.wsdl',
 *   endpoint: 'https://example.com/soap',
 *   operationHeaders: { Authorization: 'Bearer {context.token}' },
 * })
 * ```
 * @example
 * ```ts
 * loadSOAPSubgraph('billing', {
 *   source: 'https://example.com/billing?wsdl',
 *   bodyAlias: 'req',
 *   soapHeaders: {
 *     namespace: 'http://example.com/security',
 *     alias: 'sec',
 *     headers: { Token: '{context.headers.x-token}' },
 *   },
 * })
 * ```
 */
export interface SOAPSubgraphLoaderOptions {
  /**
   * URL or filesystem path to a WSDL document (and nested XSD imports).
   * Annotated GraphQL SDL is not accepted here - pass WSDL only.
   *
   * @example './services/weather.wsdl'
   */
  source?: string;
  /**
   * SOAP HTTP endpoint override (when WSDL port address should not be used as-is).
   *
   * @example 'https://example.com/soap'
   */
  endpoint?: string;
  /**
   * Headers for nested `<wsdl:import>` / `<xsd:import>` fetches inside
   * `SOAPLoader` (not sent on runtime SOAP calls). The root `source` WSDL
   * request from `loadSOAPSubgraph` does not pass these headers - authenticate
   * that fetch separately (custom compose `fetch`) if needed. Pass a plain
   * `Record` object (import a module yourself if headers live in a `.js` /
   * `.ts` file).
   *
   * @example { Authorization: 'Bearer ...' }
   */
  schemaHeaders?: Record<string, string>;
  /**
   * Headers for runtime SOAP calls (baked into `@source` / `@connect`). Not used
   * for WSDL / XSD fetch - see `schemaHeaders` for compose-time fetches.
   *
   * @example { Authorization: 'Bearer {context.headers.authorization}' }
   */
  operationHeaders?: Record<string, string>;
  /**
   * Extra SOAP Header block injected into the envelope (namespace + alias +
   * child elements). Distinct from HTTP `operationHeaders`.
   *
   * @example { namespace: 'http://example.com/ns', headers: { Token: 'abc' } }
   */
  soapHeaders?: SOAPHeaders;
  /**
   * Alias used in the SOAP envelope for body components (XML prefix / wrapper
   * for the request body). When omitted, emit uses `body`.
   *
   * @default 'body'
   */
  bodyAlias?: string;
  /**
   * Present for compatibility, but currently unused: `loadSOAPSubgraph` does
   * not forward this field. Envelope namespace detection looks for a `soap12`
   * attribute on the WSDL definition: when present, SOAP 1.2
   * (`http://www.w3.org/2003/05/soap-envelope`) is used; otherwise SOAP 1.1
   * (`http://schemas.xmlsoap.org/soap/envelope/`) remains. A SOAP 1.2 WSDL that
   * uses a different prefix therefore stays on the 1.1 envelope namespace.
   */
  soapNamespace?: string;
}

/**
 * Mesh compose helper: load a WSDL and emit a SOAP `@connect` subgraph.
 *
 * @example
 * ```ts
 * import { loadSOAPSubgraph } from '@omnigraph/soap';
 *
 * const weather = loadSOAPSubgraph('weather', {
 *   source: './weather.wsdl',
 *   endpoint: 'https://example.com/soap',
 * });
 * ```
 *
 * @param subgraphName Subgraph name (also `@source(name:)`).
 * @param options See {@link SOAPSubgraphLoaderOptions}.
 */
export function loadSOAPSubgraph(subgraphName: string, options: SOAPSubgraphLoaderOptions) {
  return ({ cwd, fetch, log }: { cwd: string; fetch: MeshFetch; log: Logger }) => {
    const soapLoader = new SOAPLoader({
      subgraphName,
      fetch,
      log,
      cwd,
      // Configuration from the user
      schemaHeaders: options.schemaHeaders,
      operationHeaders: options.operationHeaders,
      endpoint: options.endpoint,
      bodyAlias: options.bodyAlias,
      soapHeaders: options.soapHeaders,
    });
    const resolvedSource =
      stringInterpolator.parse(options.source, { env: process.env }) ?? options.source;
    return {
      name: subgraphName,
      schema$: handleMaybePromise(
        () =>
          readFileOrUrl<string>(resolvedSource, {
            allowUnknownExtensions: true,
            cwd,
            fetch,
            importFn: defaultImportFn,
            log,
          }),
        // Pass source as the base URL so nested <wsdl:import> / <xsd:import>
        // locations resolve relative to the importing document.
        wsdl =>
          handleMaybePromise(
            () => soapLoader.loadWSDL(wsdl, resolvedSource),
            () => soapLoader.buildSchema(),
          ),
      ),
    };
  };
}
