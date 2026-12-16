---
'@graphql-tools/stitch': patch
'@graphql-tools/delegate': patch
'@graphql-tools/federation': patch
'@graphql-tools/wrap': patch
---

### Motivation

- Close sticky / hop-shape deferred follow-ups from plan-stamped execute
- Keep lean thin runners aligned with classic error and raw-batch behavior
- Avoid incorrect entity reuse and hop elision under gated selections

### What

- Match plan-stamped `reuseFrom` sources by real merge-key identity
- Lean thin runners: transport rejection, per-entity errors, raw-batch guards, sync-throw schedule fail, union list merge
- Elide covered entity fetches only when producer coverage is ungated (or same-gated); rewrite dependents onto covering producers
- Keep independently gated same-key fields in `setBasics` / `preparePlanDocuments`
