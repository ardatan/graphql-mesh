---
'@graphql-tools/executor-common': patch
---

Invalidate the original response bytes when a plugin assigns errors or extensions. Consumers forwarding a complete response can then fall back to the updated result.
