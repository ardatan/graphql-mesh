---
'@graphql-tools/stitch': patch
---

Direct backbone executor uses a wire final-result path: plan-attached projection skips ExternalObject annotation copy, execute skips deep annotate/stamp when the wire projector will run, and entity-reuse hash remember is gated off (presence short-circuit remains). Root-proxy behavior is unchanged. No public API migration.
