# Random query test

This test generates queries over a few small schemas and compares what Mesh answers with an answer
that does not come from the Mesh planner. It finds wrong `null`s that nobody thought of writing a
test for.

- **Every pull request** runs the queries in `fixed-set/queries`. The test fails only when a query
  that was right becomes wrong.
- **Every night** `.github/workflows/random-queries.yml` checks new queries and keeps one GitHub
  issue up to date.

## A query failed. What now?

The message has a command for each query. It shows the expected and the actual answer, and the
requests that Mesh sent:

```sh
yarn random-query check shop '{me{reviews{author{name}}}}'
```

Every query runs with several data sets: complete, with few objects so that a query meets the same
one again, with `null`s, and with errors. Together they cover both values of the variables in
`@skip` and `@include`. Each query runs through `execute` on the stitched schema and through the
backbone executor. An answer can be wrong in three ways, the least bad first:

- `errors`: the data is right, but the errors are not.
- `request`: the data is right, but a subgraph got a bad request, such as a wrong key or a wrong
  `@requires` value. The data is only right by luck.
- `data`: the data is wrong.

## Known failures

Mesh answers some queries wrong today. Each one is a file in `fixed-set/known-failures`, with its
likely cause and a smaller query that shows the same failure. Because each is a file of its own,
pull requests that fix different queries do not conflict.

When you fix some of them, the test says so and still passes. Remove their files with:

```sh
yarn random-query prune
```

When your change makes a query wrong and you cannot avoid it, or changes the number of requests on
purpose, accept the new results. Review the files that this adds:

```sh
yarn random-query accept
```

More requests than before are reported, but they do not fail the test: a correct fix can need one
more request.

## Nightly run

```sh
yarn random-query nightly                      # a new seed
yarn random-query nightly --seed 5 --count 500 # repeat one, or run fewer queries
```

The run reduces every failure to a small query and names its likely cause. A failure is new when no
known failure has the same cause. A new fault can therefore hide behind a known one that looks the
same. This gets better as known failures are fixed and removed. The table in the summary also shows
how many queries are wrong, so compare it with earlier nights.

New failures go to the issue with the label `random-query-failures`. Later nights run the queries
from the issue again, remove those that are right or listed as known, and close the issue when none
are left. Only new failures add a comment. To list what a run found as known instead, add
`--record`.

## How it works

- `subgraphs/`: the schemas, the data, and subgraphs that reject and record a wrong, missing or
  wrongly typed key, a wrong `@requires` value, and a field they do not have.
- `queries/`: the generator. The same seed always gives the same queries.
- `check/`: compares, reduces, and names causes.
- `fixed-set/`: what pull requests run, and the known failures.
- `nightly/`: the nightly run and its issue.

The expected answer comes from graphql-js on the public schema, with a function that reads each
field directly from the data. `reference.test.ts` checks that answer, and the strict subgraphs,
against Hive Router, which plans queries without any code from Mesh. For more queries than usual:

```sh
RANDOM_QUERY_COUNT=1000 yarn test packages/federation/tests/random-query/reference
```

With 1,000 queries, one on `shop` differs. Router drops `actor.id` there, although the query selects
it without a condition, so the expected answer is right.

To add a schema, put it in `subgraphs/schemas` and run
`yarn random-query accept --seed 1 --count 50`. This generates the fixed set and its known failures
anew for all schemas. Queries that must stay in the set are in `fixed-set/pinned.ts`.
