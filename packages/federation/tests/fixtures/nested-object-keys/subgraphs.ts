const link = /* GraphQL */ `
  extend schema
    @link(
      url: "https://specs.apollo.dev/federation/v2.3"
      import: ["@key", "@external", "@requires", "@shareable"]
    )
`;

/** Most keys here contain an object, so its other fields need the key of the entity around it. */
export const subgraphs: Record<string, string> = {
  accounts: /* GraphQL */ `
    ${link}
    type Query {
      me: User
      users: [User]
    }
    type User @key(fields: "id") {
      id: ID!
      name: String
    }
  `,
  social: /* GraphQL */ `
    ${link}
    type Query {
      reviews: [Review]
      review: Review
      part: Part
      parts: [Part]
      shop: Shop
      things: [Thing]
      hits: [Hit]
      box: Box
    }
    type Review {
      author: User
      part: Part
      parts: [Part]
      lot: Lot
      route: Route
      shop: Shop
      thing: Thing
      things: [Thing]
      hits: [Hit]
    }
    type Box {
      part: Part
      shop: Shop
    }
    type User @key(fields: "id") {
      id: ID!
      bio: String
      part: Part
      parts: [Part]
      lot: Lot
      shops: [Shop]
      thing: Thing
      hits: [Hit]
      box: Box
      slot: Slot
      reviews: [Review]
    }
    interface Thing {
      depot: Depot
    }
    type Gear implements Thing @key(fields: "serial depot { code }") {
      serial: ID!
      depot: Depot
    }
    type Tool implements Thing @key(fields: "id") {
      id: ID!
      depot: Depot @shareable
    }
    union Hit = Part | Lot | Tool
    type Part @key(fields: "num depot { code }") {
      num: ID!
      depot: Depot
      label: String
    }
    type Depot {
      code: ID! @shareable
      city: String
    }
    type Lot @key(fields: "site { code zone { id } }") {
      site: Site
      area: Int
    }
    type Site {
      code: ID! @shareable
      zone: Zone @shareable
      floor: Int
    }
    type Zone {
      id: ID! @shareable
      color: String
    }
    type Route @key(fields: "from { code } to { code }") {
      from: Depot
      to: Depot
    }
    type Shop @key(fields: "id") @key(fields: "addr { zip } name") {
      id: ID!
      name: String
      addr: Addr @shareable
    }
    type Addr {
      zip: ID! @shareable
    }
    type Slot @key(fields: "pos shelf { id }") {
      pos: ID!
      shelf: Shelf
    }
    type Shelf @key(fields: "id") {
      id: ID!
    }
  `,
  catalog: /* GraphQL */ `
    ${link}
    type Query {
      topPart: Part
      topLot: Lot
    }
    type User @key(fields: "id") {
      id: ID!
      fav: Part
      favs: [Part]
    }
    type Gear @key(fields: "serial depot { code }") {
      serial: ID!
      depot: Depot
    }
    type Tool @key(fields: "id") {
      id: ID!
      depot: Depot @shareable
      brand: String
    }
    type Part @key(fields: "num depot { code }") {
      num: ID!
      depot: Depot
      name: String
      cost: String
      twin: Part
      lot: Lot
    }
    type Depot {
      code: ID! @shareable
      zone: String
      boss: User
    }
    type Lot @key(fields: "site { code zone { id } }") {
      site: Site
      price: Int
    }
    type Site {
      code: ID! @shareable
      zone: Zone @shareable
      owner: String
    }
    type Zone {
      id: ID! @shareable
      shade: String
    }
    type Slot @key(fields: "pos shelf { id }") {
      pos: ID!
      shelf: Shelf
      note: String
    }
    type Shelf @key(fields: "id") {
      id: ID!
    }
    type Route @key(fields: "from { code } to { code }") {
      from: Depot
      to: Depot
    }
    type Shop @key(fields: "addr { zip } name") {
      name: String @external
      addr: Addr @shareable
      opens: String
    }
    type Addr {
      zip: ID! @shareable
      town: String
    }
  `,
  stock: /* GraphQL */ `
    ${link}
    type Part @key(fields: "num depot { code }") {
      num: ID!
      depot: Depot
      qty: Int
    }
    type Depot {
      code: ID! @shareable
      dock: Int
    }
    type Gear @key(fields: "serial depot { code }") {
      serial: ID!
      depot: Depot
    }
    type Tool @key(fields: "id") {
      id: ID!
      depot: Depot @shareable
    }
    type Route @key(fields: "from { code } to { code }") {
      from: Depot
      to: Depot
    }
    type Shop @key(fields: "id") {
      id: ID!
      addr: Addr @shareable
      staff: Int
    }
    type Addr {
      zip: ID! @shareable
      lat: Int
    }
    type Shelf @key(fields: "id") {
      id: ID!
      load: Int
    }
    type Lot @key(fields: "site { code zone { id } }") {
      site: Site
      tax: String @requires(fields: "site { floor }")
    }
    type Site {
      code: ID! @shareable
      zone: Zone @shareable
      floor: Int @external
    }
    type Zone {
      id: ID! @shareable
    }
  `,
};
