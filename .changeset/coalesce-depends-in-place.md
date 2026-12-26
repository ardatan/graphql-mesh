---
'@graphql-tools/stitch': patch
---

Reduce cold query planning time for operations that span many subgraphs. While combining same-path entity fetches, the planner copied its whole dependency table each time it saw a new fetch, and copied the list of fetches between two candidates twice. The table now grows only the rows it uses, and the list is copied once. Query plans do not change.
