---
'@graphql-tools/stitch': patch
---

When a client field already owns the `__typename` response key, plan-compile marked `__stitch_typename` injects and promote them onto `RUNTIME_TYPENAME` at execute time without walking selection ASTs, so entity match/merge keeps the client value. Dependency partitions keep local sibling reservations together with client reservations. Abstract projection applies the possible-type set to stored runtime stamps, client-owned list merges keep the first concrete list element on a type mismatch, and interface or union completion reads the runtime stamp when `__typename` is a client-owned alias.
