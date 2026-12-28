---
'@graphql-tools/batch-delegate': patch
'@graphql-tools/delegate': patch
---

Report each list item error at that item's path

When a deferred field failed for several items of a list, every error used the path of the first item, for example `["parts", 0, "stock"]` for both items. Each error now uses the path of the item it belongs to, such as `["parts", 0, "stock"]` and `["parts", 1, "stock"]`. The returned data is unchanged.
