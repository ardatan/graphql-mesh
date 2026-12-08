---
'@graphql-tools/stitch': patch
---

On entity-representable `@shareable` paths that can still be resolved in multiple subgraphs, omit exclusive union-member field selections (keep `__typename` / intersection members) so clients see null for those fields.

Membership is checked against the parent union on each candidate (not bare type presence). Path candidates only include targets whose entity key the source can supply (including typed key arms on interfaces the source implements). Exclusive omission applies to union parents, not interface parents. Local field owners stay in the candidate set even when another subgraph registers a unique merge owner. Interface and nested-union conditions expand onto concrete members before exclusion, including gateway-only interface branches; nested-union membership uses the gateway union when subgraphs define partial member lists. Typename stubs are emitted only for members of the local parent union. When exclusive-only fragments would otherwise drop the containing field, a `__typename` stub is kept.

Unique paths are unchanged - simple `partial-union` still keeps exclusive fragments, and fields like `bWrapper` that force a single subgraph still return exclusive member fields.
