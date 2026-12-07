import { Opts } from '@e2e/opts';
import { defineConfig as defineGatewayConfig } from '@graphql-hive/gateway';
import { defineConfig, loadSubgraphFromSDL } from '@graphql-mesh/compose-cli';

const opts = Opts(process.argv);
// Optional: Hive Gateway also imports this file for `gatewayConfig` without
// `--upstream_port`. Compose always passes the service port via createTenv.
const upstreamPort = opts.getServicePort('upstream');

/**
 * Hand-written Connect subgraph for Hive Gateway and Apollo Router queryParams
 * parity. baseURL embeds a shared query param so append-only / no-dedupe can be
 * observed.
 *
 * Covered forms: `$args`, `id: $args.ids`, `limit: $(10)`, plus shared static
 * URL / queryParams literals for deepObject-looking keys and OData `@alias`
 * repeats (Router rejects object-valued `$args` mappings and Mesh JSON-stringifies
 * `@` arrays, so those dynamic forms are covered in unit tests instead).
 */
const SDL = /* GraphQL */ `
  extend schema
    @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
    @source(
      name: "api"
      http: {
        baseURL: "http://127.0.0.1:${upstreamPort}/products?shared=from-source"
        queryParams: "limit: $(10)"
      }
    )

  directive @link(url: String!, import: [String]) repeatable on SCHEMA
  directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
  directive @connect(
    source: String
    http: ConnectHTTP
    selection: String!
    entity: Boolean
  ) repeatable on FIELD_DEFINITION | OBJECT

  input ConnectHTTP {
    GET: String
    queryParams: String
  }
  input SourceHTTP {
    baseURL: String!
    queryParams: String
  }

  type Query {
    byArgs(availability: String, limit: Int): [Pet]
      @connect(source: "api", http: { GET: "/", queryParams: "$args" }, selection: "name")

    byIds(ids: [ID!]): [Pet]
      @connect(source: "api", http: { GET: "/", queryParams: "id: $args.ids" }, selection: "name")

    withLimit: [Pet]
      @connect(source: "api", http: { GET: "/", queryParams: "limit: $(10)" }, selection: "name")

    # Shared on both runners: static bracket keys (not filter: $args.filter).
    nestedStatic: [Pet]
      @connect(
        source: "api"
        http: {
          GET: "/"
          queryParams: """
            "filter[gt]": $(1)
            "filter[lt]": $(9)
          """
        }
        selection: "name"
      )

    # Shared on both runners: repeated @alias values in the path query string
    # (not "@colors": $args.colors, which Mesh JSON.stringifies and Router repeats).
    odataColorsStatic: [Pet]
      @connect(
        source: "api"
        http: { GET: "/?@colors=red&@colors=blue" }
        selection: "name"
      )

    appendProbe: [Pet]
      @connect(
        source: "api"
        http: {
          GET: "/?shared=from-connect-path"
          queryParams: """shared: $("from-connect-qp")"""
        }
        selection: "name"
      )
  }

  type Pet {
    name: String
  }
`;

export const composeConfig = defineConfig({
  subgraphs: [
    {
      sourceHandler: loadSubgraphFromSDL('api', SDL),
    },
  ],
});

export const gatewayConfig = defineGatewayConfig({});
