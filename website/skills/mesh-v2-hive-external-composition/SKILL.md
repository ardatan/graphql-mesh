---
name: mesh-v2-hive-external-composition
description: >-
  Deploy @graphql-mesh/hive-external-composition (Docker, npm/Node.js, Cloudflare Workers, Bun,
  Azure Functions, or GCP) and register its /compose endpoint in Hive Console so Hive can compose
  GraphQL Mesh subgraphs using Connectors. Temporary workaround until Hive Console supports
  Connectors natively. Use this skill when: (1) Hive Console must compose Mesh Connectors subgraphs,
  (2) deploying the Mesh external composition service, (3) registering or testing the /compose
  endpoint in Hive Console, (4) debugging health checks or signature verification for external
  composition.
metadata:
  version: '1.1.0'
---

# GraphQL Mesh: Hive Console external composition

## Process

- [ ] Step 1: Confirm package/image availability (unpublished builds must stop clearly)
- [ ] Step 2: Collect runtime, public HTTPS base URL, and `SECRET`
- [ ] Step 3: Deploy the selected runtime behind HTTPS on a standard port for Hive Cloud
- [ ] Step 4: Register `<base-url>/compose` and `SECRET` in Hive Console; click Test
- [ ] Step 5: Follow [validation](references/validation.md); use
      [troubleshooting](references/troubleshooting.md) on failure

## Important notices

- **Temporary workaround:** This external composition service is a temporary workaround needed only
  until Hive Console supports Connectors natively (including newer Federation versions such as
  Federation v2.14). Once that native support lands, this service is no longer needed and Hive
  Console will compose Mesh supergraphs directly.
- **Release status:** `@graphql-mesh/hive-external-composition` and
  `ghcr.io/ardatan/mesh-hive-external-composition` are introduced in PR #9972
  (`https://github.com/ardatan/graphql-mesh/pull/9972`) and are **not released yet** on npm or GHCR.
  Check registry availability before running `npm install` or `docker pull`; stop and report clearly
  if still unpublished instead of faking an install.

## Goal

Deploy `@graphql-mesh/hive-external-composition` (built on `fets`, `@whatwg-node/server`, and
WebCrypto) and register its `/compose` URL and signature secret in Hive Console.

## Inputs to collect (ask for missing values instead of guessing)

- Target runtime: `docker` | `node-npm` | `cloudflare-workers` | `bun` | `azure-functions` |
  `gcp-functions` | `gcp-cloud-run`
- Public HTTPS base URL: for Hive Cloud, must use a public hostname on standard port `443` (HTTPS)
  or `80` (HTTP) because Hive Cloud calls external composition from a Cloudflare Worker with a
  60-second timeout; self-hosted Hive can reach an internal URL
- `SECRET`: shared secret for `x-hive-signature-256` HMAC-SHA256 verification (generate with
  `openssl rand -hex 32` if needed; pass via env var or secret manager, never commit)
- Optional overrides: `PORT` (default `3069`), `HOST` (default `0.0.0.0`), `MAX_BODY_BYTES` (default
  `52428800`, 50 MiB)

## Ordered steps

1. Verify whether `@graphql-mesh/hive-external-composition` or
   `ghcr.io/ardatan/mesh-hive-external-composition` is published. If unpublished, stop and inform
   the user.
2. Set up the selected runtime:
   - **Docker:**

```bash
export SECRET="$(openssl rand -hex 32)"
docker run -d \
  --name mesh-hive-external-composition \
  -p 3069:3069 \
  -e SECRET="$SECRET" \
  ghcr.io/ardatan/mesh-hive-external-composition:latest
```

- **npm / Node.js:** install `@graphql-mesh/hive-external-composition` and `graphql`, then run
  `SECRET="$SECRET" PORT=3069 npx mesh-hive-external-composition` (or embed
  `createExternalCompositionHandler` with `server.requestTimeout = 60_000`, or
  `createExternalCompositionServer` from `@graphql-mesh/hive-external-composition/node`).
- **Cloudflare Workers:** create `src/index.ts` calling `createExternalCompositionHandler` and
  `wrangler.jsonc` with `"limits": { "cpu_ms": 60000 }`, then run `wrangler secret put SECRET`.
  Account for Workers limits: Free plan 10 ms CPU is too low (use Workers Paid, 30 s default, set
  `limits.cpu_ms` to at least `60000` for Hive's 60 s timeout), and isolates have a 128 MB memory
  limit (use Docker or Node.js/Bun for very large supergraphs).
- **Bun:** create `server.ts` with
  `Bun.serve({ port: Number(process.env.PORT ?? 3069), fetch: handler })`.
- **Azure Functions (v4):** create `src/functions/hiveExternalComposition.ts` with
  `app.http('hiveExternalComposition', { route: '{*path}', methods: ['GET', 'HEAD', 'POST'], authLevel: 'anonymous', handler: (request, context) => handler.fetch(request as unknown as Request, { context }) })`.
  Set `extensions.http.routePrefix` to `""` in `host.json` so `/compose` and `/health` are not
  prefixed with `/api`.
- **Google Cloud Functions / Cloud Run:** for Functions Framework, bridge `req.rawBody` into
  `handler.fetch` (preserve original signed bytes; do not re-serialize `req.body`). For Cloud Run,
  deploy `ghcr.io/ardatan/mesh-hive-external-composition:latest` on port `3069` with `SECRET`.

3. Put the service behind HTTPS on a public hostname and standard port (`443` or `80`) for Hive
   Cloud.
4. Register in Hive Console:
   - Open the Federation project -> **Settings -> External Composition**.
   - Enter `<base-url>/compose` (must end in `/compose`).
   - Enter the exact `SECRET` value used by the service.
   - Save and click **Test**.

## ALWAYS / NEVER / PREFER

- ALWAYS stop clearly when the package or image is unpublished
- ALWAYS keep `SECRET` in env or a secret manager
- NEVER print, echo, log, or commit `SECRET` or any Hive token
- NEVER hardcode `SECRET` in `wrangler.jsonc`, Dockerfiles, source files, or git commits
- NEVER guess the hosting runtime or public hostname
- PREFER Docker or Node/Bun for very large supergraphs over Workers memory limits

## Reference files

- [Validation](references/validation.md)
- [Troubleshooting](references/troubleshooting.md)

## Docs to fetch

- `/v2/registry/hive-console/external-composition.md`
- `/v2/registry/hive-console.md`
- `/v2/concepts/federation/terms.md`
