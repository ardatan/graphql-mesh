import type { SchemaName } from '../subgraphs/schemas/index.js';

/** Queries that a change once broke while all other tests passed. They are part of the fixed set. */
export const PINNED: Record<SchemaName, readonly string[]> = {
  shop: [
    // `item { title }` below a value type with `@provides`: the key was not requested.
    '{ items { reviews { author { score reviews { box { item { title } } } } } } }',
    // `friend` is not in the subgraph that returns `author`, so `score` ran before it.
    '{ me { reviews { author { reviews { author { friend { score } score } } } } } }',
    // A provided field was cut when its parent was selected twice.
    '{ toy { reviews { item { reviews { author { nick } author { name } } } } } }',
    // A nested field was skipped because its name was already planned.
    `{ any { ... on Book { reviews { item { title ... on Book { pages } } } }
        ... on Book { reviews { plain { nick reviews {
          item { ... on Mag { title } } item { ... on Book { pages } ... on Item { title } } } } } } } }`,
  ],
  library: [],
  travel: [],
  market: [
    // `name` was dropped from the request for `product`, and so was the key `upc`.
    '{ users { reviews { product { name } } } }',
  ],
};
