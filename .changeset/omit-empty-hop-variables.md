---
'@graphql-tools/stitch': patch
---

Omit empty `variables` on lean root Fetch hops (no client vars / unused names). Explain plugins and `onSubgraphExecute` observers no longer see extraneous `variables: {}`; HTTP serialize already dropped empty maps on the wire.
