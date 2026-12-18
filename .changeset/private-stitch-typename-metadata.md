---
'@graphql-tools/stitch': patch
---

When a client field already owns the `__typename` response key, plan-compile marked `__stitch_typename` injects and promote them onto `RUNTIME_TYPENAME` at execute time without walking selection ASTs, so entity match/merge keeps the client value
