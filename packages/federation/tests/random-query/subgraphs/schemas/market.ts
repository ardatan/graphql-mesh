/**
 * Built with the stitching directives instead of federation. A type has both `@key` and `@merge`,
 * and `Product` can be looked up by two different keys in one subgraph but by only one in others.
 */
export const market = {
  accounts: /* GraphQL */ `
    type Query {
      users: [User]
      _users(ids: [ID!]!): [User]! @merge(keyField: "id")
    }
    type User @key(selectionSet: "{ id }") {
      id: ID!
      name: String
      username: String
    }
  `,
  products: /* GraphQL */ `
    type Query {
      products(first: Int): [Product]
      _products(upcs: [ID!]!): [Product]! @merge(keyField: "upc")
    }
    type Product @key(selectionSet: "{ upc }") {
      upc: ID!
      name: String
      price(currency: String = "EUR"): Int
    }
  `,
  makers: /* GraphQL */ `
    type Query {
      makers: [Maker]
      _makers(ids: [ID!]!): [Maker]! @merge(keyField: "id")
      _productsByUpc(upcs: [ID!]!): [Product]! @merge(keyField: "upc")
      _productsById(ids: [ID!]!): [Product]! @merge(keyField: "id")
    }
    type Maker @key(selectionSet: "{ id }") {
      id: ID!
      brand: String
      flagship: Product
    }
    type Product {
      id: ID!
      upc: ID!
      maker: Maker
    }
  `,
  stock: /* GraphQL */ `
    type Query {
      inStock: [Product]
      _stock(ids: [ID!]!): [Product]! @merge(keyField: "id")
    }
    type Product @key(selectionSet: "{ id }") {
      id: ID!
      inStock: Boolean
    }
  `,
  reviews: /* GraphQL */ `
    type Query {
      reviews: [Review]
      _reviewUsers(ids: [ID!]!): [User]! @merge(keyField: "id")
      _reviewProducts(upcs: [ID!]!): [Product]! @merge(keyField: "upc")
    }
    type Review {
      id: ID!
      body: String
      author: User
      product: Product
    }
    type User @key(selectionSet: "{ id }") {
      id: ID!
      reviews: [Review]
    }
    type Product @key(selectionSet: "{ upc }") {
      upc: ID!
      reviews: [Review]
    }
  `,
};
