# Validation (Hive external composition)

## Checklist

- [ ] `curl -fsS http://localhost:3069/health` (or your public base URL + `/health`) returns HTTP
      `200` with `{"status":"ok"}`
- [ ] Hive Console External Composition URL ends with `/compose`
- [ ] Hive Console **Test** succeeds (reachability and `x-hive-signature-256` verified)
- [ ] Ready to continue with `mesh-v2-publish-hive-console`

## Commands

```bash
curl -fsS http://localhost:3069/health
# Or: curl -fsS "https://your-host.example/health"
```
