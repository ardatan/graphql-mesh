---
'@graphql-mesh/config': minor
'@graphql-mesh/runtime': minor
'@graphql-mesh/utils': minor
'@graphql-mesh/merger-federation': minor
'@graphql-tools/stitch': patch
---

Stop synthesizing classic resolvers for `@resolveTo` directives in `additionalTypeDefs` in legacy Mesh and pass the directives through as `typeDefs` so the stitch backbone plans them directly (`Fetch`, `BatchFetch`, and `Subscription` hops).

- `processConfig` (`@graphql-mesh/config`) no longer calls `resolveAdditionalResolvers` on `@resolveTo` directives extracted from `additionalTypeDefs`; it only prepends the `@resolveTo` directive definition when missing.
- `getMesh` (`@graphql-mesh/runtime`) ensures the `@resolveTo` directive definition is present on `additionalTypeDefs` and routes `@resolveTo(pubsubTopic:)` subscriptions without a classic `subscribe` function to the backbone executor.
- `FederationMerger` (`@graphql-mesh/merger-federation`) composes single-source schemas when `additionalTypeDefs` uses `@resolveTo` and attaches the backbone executor to `schema.extensions`.
- `stitchSchemas` (`@graphql-tools/stitch`) records fields introduced by `ObjectTypeExtension` / `InterfaceTypeExtension` in `stitchingInfo.localFields` so `extend type ... { field @resolveTo(...) }` works without stub resolvers.
- User-written `additionalResolvers` and `@pubsubOperation` subscriptions remain on the classic resolver path.
- `getAdditionalResolversFromTypeDefs` in `@graphql-mesh/utils` is removed. It turned `@resolveTo` directives in `additionalTypeDefs` into resolver configuration objects, and there is no equivalent extractor: `ensureResolveToDirectiveDefinition`, `hasResolveToDirective`, and `hasResolveToDirectiveDefinition` only inject or detect the `@resolveTo` directive definition and usage, and do not return resolver configuration. Callers should declare `@resolveTo` in `additionalTypeDefs` and let the stitch backbone plan it, or write the resolver configuration themselves in `additionalResolvers`.

Migration:

No SDL or YAML config changes are required for `@resolveTo` in `additionalTypeDefs`. If custom code inspected generated resolvers on `@resolveTo` fields (such as `field.resolve` or `field.subscribe`) or relied on `processConfig` pushing synthesized resolvers into `additionalResolvers`, migrate to standard execution through `mesh.execute` / `mesh.subscribe` or supply a user-written resolver in `additionalResolvers`:

Before:

```ts
// Relied on processConfig synthesizing classic resolvers from @resolveTo in additionalTypeDefs
const processed = await processConfig(config);
const generated = processed.additionalResolvers; // previously included synthesized @resolveTo resolvers
```

After:

```ts
// @resolveTo stays on additionalTypeDefs and is planned by the stitch backbone during execution
const mesh = await getMesh(await processConfig(config));
const result = await mesh.execute('{ books { title author { name } } }');
```
