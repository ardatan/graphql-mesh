import { Opts } from '@e2e/opts';
import { defineConfig as defineGatewayConfig } from '@graphql-hive/gateway';
import { defineConfig, loadSubgraphFromSDL } from '@graphql-mesh/compose-cli';

const opts = Opts(process.argv);
const upstreamPort = opts.getServicePort('upstream');

/**
 * Hand-written Connect subgraph for Hive Gateway and Apollo Router entity
 * `$batch` / `$this` e2e. Review fields return product stubs; product types
 * use type-level `@connect` so both runtimes fill via entity batch / `$this`.
 */
const SDL = /* GraphQL */ `
  extend schema
    @link(url: "https://specs.apollo.dev/connect/v0.4", import: ["@connect", "@source"])
    @source(name: "api", http: { baseURL: "http://127.0.0.1:${upstreamPort}" })

  directive @link(url: String!, import: [String]) repeatable on SCHEMA
  directive @source(name: String!, http: SourceHTTP!) repeatable on SCHEMA
  directive @connect(
    source: String
    http: ConnectHTTP
    selection: String!
    entity: Boolean
    batch: BatchSettings
  ) repeatable on FIELD_DEFINITION | OBJECT

  input ConnectHTTP {
    GET: String
    POST: String
    headers: [HTTPHeaderMapping!]
    body: String
    queryParams: String
  }
  input SourceHTTP {
    baseURL: String!
  }
  input HTTPHeaderMapping {
    name: String!
    value: String
    from: String
  }
  input BatchSettings {
    maxSize: Int
  }

  type Query {
    reviewsQp: [ReviewQp]
      @connect(
        source: "api"
        http: { GET: "/reviews-qp" }
        selection: "id product: { id: productId }"
      )

    reviewsBody: [ReviewBody]
      @connect(
        source: "api"
        http: { GET: "/reviews-body" }
        selection: "id product: { id: productId }"
      )

    reviewsMax: [ReviewMax]
      @connect(
        source: "api"
        http: { GET: "/reviews-max" }
        selection: "id product: { id: productId }"
      )

    reviewsDupNull: [ReviewDupNull]
      @connect(
        source: "api"
        http: { GET: "/reviews-dup-null" }
        selection: "id product: { id: productId }"
      )

    reviewsThis: [ReviewThis]
      @connect(
        source: "api"
        http: { GET: "/reviews-this" }
        selection: "id product: { id: productId }"
      )
  }

  type ReviewQp {
    id: ID!
    product: ProductQp
  }

  type ProductQp
    @connect(
      source: "api"
      http: { GET: "/products", queryParams: "id: $batch.id" }
      selection: "id name"
    ) {
    id: ID!
    name: String
  }

  type ReviewBody {
    id: ID!
    product: ProductBody
  }

  type ProductBody
    @connect(
      source: "api"
      http: { POST: "/products/batch", body: "ids: $batch.id" }
      selection: "id name"
    ) {
    id: ID!
    name: String
  }

  type ReviewMax {
    id: ID!
    product: ProductMax
  }

  type ProductMax
    @connect(
      source: "api"
      http: { GET: "/products", queryParams: "id: $batch.id" }
      selection: "id name"
      batch: { maxSize: 2 }
    ) {
    id: ID!
    name: String
  }

  type ReviewDupNull {
    id: ID!
    product: ProductDupNull
  }

  type ProductDupNull
    @connect(
      source: "api"
      http: { GET: "/products", queryParams: "id: $batch.id" }
      selection: "id name"
    ) {
    id: ID!
    name: String
  }

  type ReviewThis {
    id: ID!
    product: ProductThis
  }

  type ProductThis
    @connect(
      source: "api"
      http: { GET: "/products-this/{$this.id}" }
      selection: "id name"
    ) {
    id: ID!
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
