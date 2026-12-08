# Validation (migration)

## Checklist

- [ ] Every former `.meshrc` / v1 loader source has a v2 subgraph path (SDL file and/or filtered
      generate entry)
- [ ] `pnpm exec mesh-compose -o supergraph.graphql` exits `0`
- [ ] Missing `directive` definitions for `@composeDirective` pairs are fixed
- [ ] Served field list matches what clients need (selective or filtered generate)
- [ ] One client query succeeds on Hive Gateway; Connect-only slices may also run on Apollo Router
- [ ] No secrets remain hardcoded from old config files

## Commands

```bash
pnpm exec mesh-compose -o supergraph.graphql
pnpm exec hive-gateway supergraph ./supergraph.graphql
```

Emit a single subgraph when debugging one source:

```bash
pnpm exec mesh-compose --subgraph < name > -o < name > -subgraph.graphql
```
