---
"@graphql-mesh/cli": patch
---

Compile generated Mesh artifacts via the `tsc` CLI binary instead of the TypeScript JavaScript compiler API (`ts.createProgram` / `ts.createCompilerHost`), which was removed in TypeScript 7.

dependencies updates:
  - Updated dependency [`typescript@^7.0.2`](https://www.npmjs.com/package/typescript/v/7.0.2) (from `^6.0.3`, in `dependencies`)
