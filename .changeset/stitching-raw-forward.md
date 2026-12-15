---
'@graphql-tools/stitch': minor
'@graphql-mesh/fusion-runtime': minor
---

Enable experimental forwarding with `rawForward: true` on the unified graph manager or `requestRawResponse` on a direct stitching executor request. The default remains off.

For single-fetch queries with identical client and subgraph selections, the executor verifies response keys, nullability and scalar values against the schema before returning a lazy result with a byte serializer. If verification fails, execution continues with the same response.
