---
'@graphql-tools/executor-common': patch
'@graphql-tools/executor-http': patch
---

Skip the upload scan for variables built from JSON.

`markJsonValue` from `@graphql-tools/executor-common` marks a variable value that a caller built from JSON itself, such as the `representations` of an entity fetch. `@graphql-tools/executor-http` doesn't look through marked values for files, which saves walking every representation of a large entity fetch on each request.
