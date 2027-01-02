/** Interfaces, unions, a value type and every form of `@provides`. */
export const shop = {
  catalog: /* GraphQL */ `
    type Query {
      items: [Item]
      any: [Any]
      toy: Toy
    }
    interface Item {
      id: ID!
      title: String
    }
    union Any = Book | Toy
    type Book implements Item @key(fields: "id") {
      id: ID!
      title: String @shareable
      pages: Int
    }
    type Toy implements Item @key(fields: "id") {
      id: ID!
      title: String @shareable
      age: Int
    }
    type Mag implements Item @key(fields: "id") {
      id: ID!
      title: String @shareable
    }
  `,
  social: /* GraphQL */ `
    type Query {
      reviews: [Review]
    }
    interface Item {
      id: ID!
      reviews: [Review]
    }
    union Any = Book | Toy
    type Book implements Item @key(fields: "id") {
      id: ID!
      reviews: [Review]
      title: String @external
    }
    type Toy implements Item @key(fields: "id") {
      id: ID!
      reviews: [Review]
      title: String @external
    }
    type Mag implements Item @key(fields: "id") {
      id: ID!
      reviews: [Review]
    }
    type Review @key(fields: "id") {
      id: ID!
      text: String
      author: User @provides(fields: "nick")
      plain: User
      item: Item @provides(fields: "... on Book { title } ... on Toy { title }")
      bare: Item
      any: Any @provides(fields: "... on Book { title }")
      box: Box @provides(fields: "owner { nick } item { ... on Toy { title } }")
      fav: User @provides(fields: "home { city }")
      actor: Actor @provides(fields: "... on User { nick }")
    }
    type Box {
      id: ID!
      owner: User
      item: Item
      any: Any
    }
    interface Actor {
      id: ID!
    }
    type Bot implements Actor @key(fields: "id") {
      id: ID!
    }
    type User implements Actor @key(fields: "id") {
      id: ID!
      nick: String @external
      home: Address @external
      reviews: [Review]
    }
    type Address @shareable {
      city: String
    }
  `,
  accounts: /* GraphQL */ `
    type Query {
      me: User
    }
    type User @key(fields: "id") {
      id: ID!
      nick: String @shareable
      name: String
      home: Address @shareable
      friend: User
    }
    type Address @shareable {
      city: String
    }
  `,
  stock: /* GraphQL */ `
    type Book @key(fields: "id") {
      id: ID!
      stock: Int
    }
    type Toy @key(fields: "id") {
      id: ID!
      stock: Int
    }
    type User @key(fields: "id") {
      id: ID!
      score: Int
    }
  `,
};
