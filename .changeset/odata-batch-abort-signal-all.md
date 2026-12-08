---
'@graphql-mesh/transport-connect': patch
---

OData `/$batch` coalescing now merges every in-flight request `AbortSignal` through `abortSignalAll` from `@graphql-hive/signal` (same pattern as `@graphql-mesh/batch-execute` `mergeRequests`) instead of native `AbortSignal.any` with a single-signal fallback.

**Why:** A `/$batch` POST carries N independent client requests. Cancelling one client must not cancel the shared batch HTTP call while other requests still need responses. Native `AbortSignal.any` (and `abortSignalAny`) abort as soon as any signal aborts, which kills the whole batch early. The previous fallback returned only `signals[0]`, so later signals were ignored on runtimes without `AbortSignal.any`.

**Effect:** The outer json or multipart `POST /$batch` aborts only after every participating request signal has aborted. Zero signals still omit `signal`; a single signal is still passed through unchanged. No config or API change.
