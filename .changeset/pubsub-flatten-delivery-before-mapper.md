---
'@graphql-mesh/utils': patch
---

Flatten pubsub object delivery views before `valuesFromResults` mappers in `mapPubSubPayload`. Delivery views from `Object.create(event)` keep keys on the prototype; Gateway Router Runtime wraps then JSON-stringifies `_entities` representations, which dropped inherited key fields (e.g. EDFS `Roomba Xundefined`).
