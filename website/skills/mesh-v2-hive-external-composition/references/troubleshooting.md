# Troubleshooting (Hive external composition)

| Problem                             | Likely cause                                       | Fix                                                                             |
| ----------------------------------- | -------------------------------------------------- | ------------------------------------------------------------------------------- |
| `npm install` / `docker pull` fails | Package or image not released yet                  | Stop; report unpublished status from PR #9972; do not fake an install           |
| Hive Test cannot reach the service  | Non-public host, wrong port, or missing TLS        | Use a public hostname on `443`/`80` for Hive Cloud                              |
| Signature verification fails        | `SECRET` mismatch between service and Hive Console | Re-enter the exact same secret; rotate both sides together                      |
| Timeouts on large compose           | Worker CPU/memory limits or short request timeouts | Raise `cpu_ms` / request timeout; prefer Docker or Node/Bun for large graphs    |
| Health OK but compose fails         | Body size limits or upstream compose errors        | Raise `MAX_BODY_BYTES` if needed; inspect service logs without printing secrets |

## ALWAYS / NEVER

- ALWAYS re-run Hive Console **Test** after changing `SECRET` or the public URL
- NEVER commit generated secrets into the repo
