---
"@graphql-mesh/fusion-composition": patch
"@graphql-mesh/json-schema": patch
"@graphql-mesh/merger-bare": patch
"@graphql-mesh/merger-stitching": patch
"@graphql-mesh/transform-naming-convention": patch
"@graphql-mesh/transform-replace-field": patch
"@graphql-mesh/transport-connect": patch
"@graphql-mesh/transport-protobuf": patch
"@graphql-mesh/transport-sql": patch
"@graphql-mesh/utils": patch
"@omnigraph/json-schema": patch
"@omnigraph/openapi": patch
---

GraphQL 16 and 17 compatibility across Mesh loaders, mergers, and transports

### Why
Yoga 6 and GraphQL Tools support GraphQL 16 and 17. Mesh needed one CI matrix and runtime fixes so printed schemas, mergers, Connectors, and Federation entity fields work on both majors.

### What changed
- CI dual GraphQL 16/17 matrix (yarn match-graphql). Printed-schema Jest snapshots are canonicalized so one snap file works on both majors.
- Stitching merger re-marks the unified schema assumeValid after stitchSchemas (extendSchema clears the flag).
- Connect transport wires coerceOutputValue / coerceInputValue for @regexp / @length / Date scalars and reads variableValues.coerced for OData $expand options.
- JSON Schema / OpenAPI coerce numeric enum defaults to enum keys and drop empty-string URL/email defaults so GraphQL 17 printing does not throw.
- Naming-convention preserves Apollo Connectors types/fields and rewrites enum argument defaults for GraphQL 17's default.literal shape.
- schema.extensions (Connectors @source / @link) are preserved when extending or stitching schemas under GraphQL 16.
- Federation Query._entities is installed by rebuilding the Query type so fields are real GraphQLField instances (toConfig), instead of assigning plain objects into getFields().

### Migration
No consumer config change for the common path. If you pin graphql, keep ^16 or ^17 as required by the Mesh peer range after the platform release.
