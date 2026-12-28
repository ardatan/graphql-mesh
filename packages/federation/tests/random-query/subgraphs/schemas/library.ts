/** Abstract types together with `@requires`, arguments and nested value types. */
export const library = {
  catalog: /* GraphQL */ `
    type Query {
      items(first: Int = 2): [Item]
      item(id: ID!): Item
      book: Book
      things: [Thing]
    }
    interface Item {
      id: ID!
      title(upper: Boolean): String
    }
    union Thing = Book | Toy
    type Book implements Item @key(fields: "id") {
      id: ID!
      title(upper: Boolean): String
      isbn: String
      maker: Maker
    }
    type Toy implements Item @key(fields: "id") {
      id: ID!
      title(upper: Boolean): String
      age: Int
      maker: Maker
    }
    type Maker @key(fields: "id") {
      id: ID!
      brand: String
    }
  `,
  social: /* GraphQL */ `
    type Query {
      reviews: [Review]
      me: User
    }
    interface Item {
      id: ID!
    }
    union Thing = Book | Toy
    type Book implements Item @key(fields: "id") {
      id: ID!
      reviews(first: Int): [Review]
      related: Book
    }
    type Toy implements Item @key(fields: "id") {
      id: ID!
      reviews(first: Int): [Review]
    }
    type Review @key(fields: "id") {
      id: ID!
      text: String
      item: Item
      book: Book
      author: User @provides(fields: "nick")
      box: Box
      thing: Thing
    }
    type Box {
      size: Int
      item: Item
      review: Review
    }
    type User @key(fields: "id") {
      id: ID!
      nick: String @external
      reviews(first: Int): [Review]
      fav: Item
    }
  `,
  accounts: /* GraphQL */ `
    type Query {
      users: [User]
    }
    type User @key(fields: "id") {
      id: ID!
      name: String
      nick: String @shareable
      maker: Maker
    }
    type Maker @key(fields: "id") {
      id: ID!
      city: String
    }
  `,
  stock: /* GraphQL */ `
    type Book @key(fields: "id") {
      id: ID!
      isbn: String @external
      stock(warehouse: String = "main"): Int
      shelf: String @requires(fields: "isbn")
      label: String! @requires(fields: "isbn")
    }
    type Toy @key(fields: "id") {
      id: ID!
      stock(warehouse: String = "main"): Int
    }
    type Maker @key(fields: "id") {
      id: ID!
      open: Boolean
    }
  `,
};
