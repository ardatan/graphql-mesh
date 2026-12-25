const userFragment = `fragment User on User {
  id
  username
  name
}`;

const reviewFragment = `fragment Review on Review {
  id
  body
}`;

const productFragment = `fragment Product on Product {
  inStock
  name
  price
  shippingEstimate
  upc
  weight
}`;

/** Suite 4-subgraph planning queries. `__ID__` keeps response keys stable. */
export const SMALL_QUERIES = {
  simple: `query Simple__ID__ {
  top__ID__: topProducts {
    upc
    name
    price
  }
}`,
  federated: `${userFragment}
${reviewFragment}
${productFragment}
query Federated__ID__ {
  users__ID__: users {
    ...User
    reviews {
      ...Review
      product {
        ...Product
        reviews {
          ...Review
          author {
            ...User
            reviews {
              ...Review
              product {
                ...Product
              }
            }
          }
        }
      }
    }
  }
  topProducts__ID__: topProducts {
    ...Product
    reviews {
      ...Review
      author {
        ...User
        reviews {
          ...Review
          product {
            ...Product
          }
        }
      }
    }
  }
}`,
  complex: `${userFragment}
${productFragment}
query Complex__ID__ {
  a__ID__: topProducts(first: 5) {
    ...Product
    reviews {
      id
      body
      author {
        ...User
        birthday
        reviews {
          id
          product {
            ...Product
            reviews {
              id
              author {
                username
              }
            }
          }
        }
      }
    }
  }
  b__ID__: users {
    ...User
    reviews {
      id
      product {
        upc
        inStock
        shippingEstimate
        reviews {
          body
          author {
            name
            birthday
            reviews {
              product {
                name
                weight
              }
            }
          }
        }
      }
    }
  }
  c__ID__: me {
    id
    username
    reviews {
      product {
        ...Product
      }
      author {
        name
      }
    }
  }
  d__ID__: user(id: "1") {
    name
    reviews {
      product {
        shippingEstimate
        reviews {
          author {
            reviews {
              product {
                inStock
                price
              }
            }
          }
        }
      }
    }
  }
  e__ID__: topProducts(first: 2) {
    name
    inStock
    reviews {
      author {
        username
        name
        reviews {
          body
          product {
            shippingEstimate
            name
          }
        }
      }
    }
  }
  f__ID__: users {
    username
    reviews {
      author {
        birthday
      }
      product {
        price
        weight
        inStock
      }
    }
  }
}`,
} as const;

export type SmallQueryName = keyof typeof SMALL_QUERIES;
