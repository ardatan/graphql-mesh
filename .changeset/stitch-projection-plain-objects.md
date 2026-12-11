---
'@graphql-tools/stitch': patch
---

Project responses into plain `{}` objects (Hive Gateway router-runtime #2816) so V8 can use fast properties when building and stringifying. Capture delegate ExternalObject symbols once on the projection/merge hot path to cut ESM export-getter overhead under vitest benches.
