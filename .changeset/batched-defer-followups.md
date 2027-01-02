---
'@graphql-tools/batch-delegate': patch
'@graphql-tools/delegate': patch
---

Keep batched deferred errors and streamed lists on the caller that loaded them

A deferred field error from a batched load could keep the batch field path, such as `["users", "bad"]`, instead of the caller path `["a", "bad"]`. Each caller now reports that error on its own path.

A batched object with a field error keeps the rest of a nested `@stream` list. A reader that is already waiting for the next streamed item receives the item error, not a bare null.

An alias on one interface implementation no longer loses its value because another implementation uses that alias for a different field.
