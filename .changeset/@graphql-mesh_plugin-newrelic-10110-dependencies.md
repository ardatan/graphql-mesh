---
"@graphql-mesh/plugin-newrelic": patch
---

dependencies updates:
  - Updated dependency [`newrelic@14.14.0` ↗︎](https://www.npmjs.com/package/newrelic/v/14.14.0) (from `13.19.0`, in `devDependencies`)
  - Updated peer dependency `newrelic` to also allow `^14.0.0`

Drop Cross Application Tracing (CAT) helpers removed in New Relic Node agent 14. External fetch header injection now relies on distributed tracing only. Tests use `TestAgent.makeFullyInstrumented()` because agent 14 removed `shimmer.registerCoreInstrumentation`.
