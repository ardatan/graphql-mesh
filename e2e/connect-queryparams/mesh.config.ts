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
 * Covered forms: `$args`, `id: $args.ids`, `limit: $(10)`, and the loader emit
 * shape for OpenAPI deepObject (`"filter[gt]": $args.filter.gt`). OData `@alias`
 * JSON encoding is Mesh-only (OData loader); OpenAPI explode arrays are covered
 * by `id: $args.ids`.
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

    # Same shape OpenAPI/json-schema loaders emit for deepObject + known props
    # (not the unexpanded fallback `filter: $args.filter`, which Router rejects).
    nested(filter: FilterInput): [Pet]
      @connect(
        source: "api"
        http: {
          GET: "/"
          queryParams: """
            {
              "filter[gt]": $args.filter.gt
              "filter[lt]": $args.filter.lt
            }
          """
        }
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

  input FilterInput {
    gt: Int
    lt: Int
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
