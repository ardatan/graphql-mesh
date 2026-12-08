# Validation (Hive external composition)

## Checklist

- [ ] Package or image is actually published (or the agent stopped with a clear unpublished report)
- [ ] `curl <base-url>/health` returns HTTP `200` with `{"status":"ok"}`
- [ ] Hive Console External Composition URL ends with `/compose`
- [ ] Hive Console **Test** succeeds (reachability and `x-hive-signature-256` verified)
- [ ] Ready to continue with `mesh-v2-publish-hive-console`

## Commands

```bash
curl -fsS < base-url > /health
```
