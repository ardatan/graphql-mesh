/** Object types only: several keys per type, a compound key with a number, enums and input objects. */
export const travel = {
  trips: /* GraphQL */ `
    type Query {
      trip(id: ID!): Trip
      trips(filter: TripFilter): [Trip!]!
    }
    enum Season {
      SUMMER
      WINTER
    }
    input TripFilter {
      season: Season
      limit: Int
    }
    type Trip @key(fields: "id") {
      id: ID!
      name: String!
      season: Season
      hotel: Hotel
      stops: [City!]!
      leader: Person
    }
    type Hotel @key(fields: "code") {
      code: ID!
    }
    type City @key(fields: "id") {
      id: ID!
    }
    type Person @key(fields: "id") {
      id: ID!
    }
  `,
  places: /* GraphQL */ `
    type Query {
      cities: [City]
    }
    type Hotel @key(fields: "code") @key(fields: "id") {
      id: ID!
      code: ID!
      name: String
      stars: Int
      city: City
    }
    type City @key(fields: "id") @key(fields: "zip country") {
      id: ID!
      zip: Int!
      country: String!
      name(lang: String = "en"): String
      hotels(minStars: Int): [Hotel]
    }
  `,
  people: /* GraphQL */ `
    type Query {
      me: Person
    }
    type Person @key(fields: "id") {
      id: ID!
      name: String
      home: City
      trips: [Trip]
      guide: Person
    }
    type City @key(fields: "zip country") {
      zip: Int!
      country: String!
      mayor: Person
    }
    type Trip @key(fields: "id") {
      id: ID!
      guests: [Person]
    }
  `,
  prices: /* GraphQL */ `
    type Hotel @key(fields: "id") {
      id: ID!
      stars: Int @external
      price(nights: Int! = 1): Int
      deal: String @requires(fields: "stars")
    }
    type Trip @key(fields: "id") {
      id: ID!
      name: String! @external
      season: Season @external
      price: Int
      offer: String @requires(fields: "name season")
    }
    enum Season {
      SUMMER
      WINTER
    }
  `,
};
