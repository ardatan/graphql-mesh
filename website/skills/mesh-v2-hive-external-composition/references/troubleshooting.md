# Troubleshooting (Hive external composition)

| Problem                             | Likely cause                                       | Fix                                                                                                                                                                                                       |
| ----------------------------------- | -------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `npm install` / `docker pull` fails | Network, registry auth, or wrong package/image tag | Confirm registry access and the package or image name; retry with a clean cache                                                                                                                           |
| Hive Test cannot reach the service  | Non-public host, wrong port, or missing TLS        | Use a public hostname on `443`/`80` for Hive Cloud                                                                                                                                                        |
| Signature verification fails        | `SECRET` mismatch between service and Hive Console | Re-enter the exact same secret; rotate both sides together                                                                                                                                                |
| Timeouts on large compose           | Worker CPU/memory limits or short request timeouts | Raise `cpu_ms` / request timeout; prefer Docker or Node/Bun for large graphs                                                                                                                              |
| Health OK but compose fails         | Body size limits or upstream compose errors        | CLI / Docker: raise `MAX_BODY_BYTES`. Embedded `createExternalCompositionHandler({ secret, maxBodyBytes })` ignores env alone -- pass `maxBodyBytes` and redeploy. Inspect logs without printing secrets. |

## ALWAYS / NEVER

- ALWAYS re-run Hive Console **Test** after changing `SECRET` or the public URL
- NEVER commit generated secrets into the repo
