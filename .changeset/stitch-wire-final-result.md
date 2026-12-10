---
'@graphql-tools/stitch': patch
---

Direct backbone executor uses a wire final-result path: plan-attached projection skips ExternalObject annotation copy, and execute skips deep annotate/stamp when the wire projector will run. Entity-reuse hash remember/copy stays on so overlapping `_entities` hops stay deduped. Root-proxy behavior is unchanged. No public API migration.
