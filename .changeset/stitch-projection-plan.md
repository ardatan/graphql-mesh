---
'@graphql-tools/stitch': patch
---

Build a response projection plan once during stitch plan build and walk it at execute time. Projection reuses the execute variable bag and stamped type metadata instead of repeating collectFields, isXType, and getVariableValues on every project. Behavior for skip/include, abstract types, non-null propagation, ExternalObject symbols, local root leaves, and pubsub dual-bag is unchanged.
