---
'@graphql-tools/batch-delegate': patch
'@graphql-tools/delegate': patch
---

Report each list item error at that item's path

When a deferred field failed for several items of a list, every error used the path of the first item, for example `["parts", 0, "stock"]` for both items. Each error now uses the path of the item it belongs to, such as `["parts", 0, "stock"]` and `["parts", 1, "stock"]`. The returned data is unchanged.

A batched load relocates a rejected error, and each error of a rejected aggregate, with the path of the caller that loaded it. A single key that returns a list keeps the list index already on the error.

A streamed object item keeps a field error on that item, such as `["box", "parts", 1, "label"]`. A streamed item error under an alias uses the alias path, such as `["alias", "nums", 1]`.
