# Validation (publish to Hive Console)

## Checklist

- [ ] If Connectors are present, Hive Console external composition Test already passed
- [ ] Non-Connect Mesh directives include `@composeDirective` and matching `directive` definitions
- [ ] `HIVE_TOKEN` (and `HIVE_TARGET` when required) are set without printing values
- [ ] Every `hive schema:check` exits `0`
- [ ] Every `hive schema:publish` exits `0`
- [ ] Hive Console shows a valid composed supergraph

## Commands

```bash
pnpm exec hive schema:check \
  --registry.accessToken "$HIVE_TOKEN" \
  --target "$HIVE_TARGET" \
  --service <service> \
  <schema-file>

pnpm exec hive schema:publish \
  --registry.accessToken "$HIVE_TOKEN" \
  --target "$HIVE_TARGET" \
  --service <service> \
  --url "<url>" \
  --author "$(git log -1 --format=%an)" \
  --commit "$(git rev-parse HEAD)" \
  <schema-file>
```
