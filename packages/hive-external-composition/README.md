# `@graphql-mesh/hive-external-composition`

Hive Console external composition service powered by GraphQL Mesh.

Hive's default built-in composition does not support the Federation `@link` versions and Connectors
directives emitted by Mesh (such as `connect/v0.4` and `federation/v2.14`). Deploy this service in
your own infrastructure and register its `/compose` URL in Hive Console so Hive composes your
subgraphs through the same Mesh composition pipeline used by `mesh compose`.

The HTTP handler is built on `fets` and `@whatwg-node/server` with WebCrypto (`crypto.subtle`), so
the same exported fetch handler runs on Node.js, Bun, Deno, Cloudflare Workers, Azure Functions, and
Google Cloud Functions/Run.

## Endpoints

- `POST /compose` - Receives Hive's JSON array of `{ sdl, name, url }` subgraphs, verifies
  `x-hive-signature-256` (HMAC-SHA256 hex digest over the raw request body bytes before JSON
  parsing), validates the request body schema, composes through Mesh, and returns Hive's external
  composition JSON response.
- `GET /health` (`HEAD /health`) - Returns HTTP `200` with `{"status":"ok"}` for readiness and
  liveness probes.

## Environment Variables

| Variable         | Required | Default    | Description                                                            |
| ---------------- | -------- | ---------- | ---------------------------------------------------------------------- |
| `SECRET`         | Yes      | -          | Shared secret used to verify `x-hive-signature-256` from Hive Console. |
| `PORT`           | No       | `3069`     | Port the HTTP server listens on.                                       |
| `HOST`           | No       | `0.0.0.0`  | Network interface to bind.                                             |
| `MAX_BODY_BYTES` | No       | `52428800` | Maximum allowed request body size in bytes (50 MiB).                   |

## Running with Docker

Published multi-arch (`linux/amd64` and `linux/arm64`) container image:

```
ghcr.io/ardatan/mesh-hive-external-composition
```

Generate a strong secret and start the container:

```sh
export SECRET="$(openssl rand -hex 32)"

docker run -d \
  --name mesh-hive-external-composition \
  -p 3069:3069 \
  -e SECRET="$SECRET" \
  ghcr.io/ardatan/mesh-hive-external-composition:latest
```

Pin a specific package version tag (released in lockstep with
`@graphql-mesh/hive-external-composition` on npm), for example
`ghcr.io/ardatan/mesh-hive-external-composition:0.1.0`.

Verify the container is healthy:

```sh
curl http://localhost:3069/health
# {"status":"ok"}
```

## Running with Node.js (npm)

Install the package alongside `graphql`:

```sh
npm install @graphql-mesh/hive-external-composition graphql
```

Run the CLI binary:

```sh
SECRET="replace-with-a-strong-secret" PORT=3069 npx mesh-hive-external-composition
```

Or embed the Node.js server programmatically:

```ts
import { createServer } from 'node:http'
import { createExternalCompositionHandler } from '@graphql-mesh/hive-external-composition'

const handler = createExternalCompositionHandler({
  secret: process.env.SECRET!
})

const server = createServer(handler)
server.requestTimeout = 60_000
server.listen(3069, '0.0.0.0')
```

A convenience `createExternalCompositionServer` helper with the 60-second request timeout
preconfigured is also available from `@graphql-mesh/hive-external-composition/node`.

## Running on Cloudflare Workers, Bun, Deno, Azure, and GCP

`createExternalCompositionHandler` returns a Fetch API server adapter (`@whatwg-node/server` +
`fets`) that uses WebCrypto (`crypto.subtle`) and requires no Node.js built-ins.

### Cloudflare Workers

```ts
import { createExternalCompositionHandler } from '@graphql-mesh/hive-external-composition'

interface Env {
  SECRET: string
}

let cachedSecret: string | undefined
let cachedHandler: ReturnType<typeof createExternalCompositionHandler> | undefined

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContext) {
    if (!cachedHandler || cachedSecret !== env.SECRET) {
      cachedSecret = env.SECRET
      cachedHandler = createExternalCompositionHandler({ secret: env.SECRET })
    }
    return cachedHandler.fetch(request, env, ctx)
  }
}
```

Example `wrangler.jsonc`:

```jsonc
{
  "name": "mesh-hive-external-composition",
  "main": "src/index.ts",
  "compatibility_date": "2026-12-04",
  "limits": {
    "cpu_ms": 60000
  }
}
```

Set `SECRET` with `wrangler secret put SECRET`.

Cloudflare Workers limits to keep in mind:

- **CPU time**: Schema composition is CPU-bound. Workers Free allows 10 ms CPU time per request,
  which is usually too low for multi-subgraph composition. Use Workers Paid (30 s default,
  configurable up to 5 min via `limits.cpu_ms`; set `cpu_ms` to at least `60000` to match Hive
  Console's 60-second timeout).
- **Memory**: Each Workers isolate has a 128 MB memory limit. Very large supergraphs (many subgraphs
  or multi-megabyte SDLs) can exceed 128 MB while parsing and composing ASTs; run the Docker image
  or a Node.js/Bun host for those workloads.
- **No `eval` / `new Function`**: `fets` automatically falls back to TypeBox's non-codegen validator
  when dynamic code generation is disallowed.

### Bun

```ts
import { createExternalCompositionHandler } from '@graphql-mesh/hive-external-composition'

const handler = createExternalCompositionHandler({
  secret: process.env.SECRET!
})

Bun.serve({
  port: Number(process.env.PORT ?? 3069),
  fetch: handler
})
```

### Deno

```ts
import { createExternalCompositionHandler } from '@graphql-mesh/hive-external-composition'

const handler = createExternalCompositionHandler({
  secret: Deno.env.get('SECRET')!
})

Deno.serve({ port: Number(Deno.env.get('PORT') ?? 3069) }, handler)
```

### Azure Functions (v4 HTTP Trigger)

Azure Functions prefixes HTTP routes with `/api` by default. Set `extensions.http.routePrefix` to
`""` in `host.json` so `/compose` and `/health` route directly to the handler:

```json
{
  "version": "2.0",
  "extensions": {
    "http": {
      "routePrefix": ""
    }
  }
}
```

```ts
import { app } from '@azure/functions'
import { createExternalCompositionHandler } from '@graphql-mesh/hive-external-composition'

const handler = createExternalCompositionHandler({
  secret: process.env.SECRET!
})

app.http('hiveExternalComposition', {
  route: '{*path}',
  methods: ['GET', 'HEAD', 'POST'],
  authLevel: 'anonymous',
  handler: (request, context) => handler.fetch(request as unknown as Request, { context })
})
```

### Google Cloud Functions and Cloud Run

With `@google-cloud/functions-framework`, the framework pre-parses JSON bodies and stores the
original bytes in `req.rawBody`. Forward `req.rawBody` directly to the Fetch handler instead of
passing `handler` raw (do not re-serialize `req.body`, which can alter the signed bytes):

```ts
import { http } from '@google-cloud/functions-framework'
import { createExternalCompositionHandler } from '@graphql-mesh/hive-external-composition'

const handler = createExternalCompositionHandler({
  secret: process.env.SECRET!
})

http('hiveExternalComposition', async (req, res) => {
  const url = new URL(req.originalUrl || req.url, `http://${req.headers.host || 'localhost'}`)
  const headers = new Headers()
  for (const [key, value] of Object.entries(req.headers)) {
    if (Array.isArray(value)) {
      for (const item of value) {
        headers.append(key, item)
      }
    } else if (value !== undefined) {
      headers.set(key, value)
    }
  }
  const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
  const fetchRequest = new Request(url, {
    method: req.method,
    headers,
    body: hasBody && req.rawBody ? new Uint8Array(req.rawBody) : undefined
  })
  const response = await handler.fetch(fetchRequest)
  res.status(response.status)
  response.headers.forEach((value, key) => {
    res.setHeader(key, value)
  })
  res.send(Buffer.from(await response.arrayBuffer()))
})
```

For Cloud Run, deploy `ghcr.io/ardatan/mesh-hive-external-composition:latest` directly with `SECRET`
configured and the container port set to `3069`.

## Registering in Hive Console

1. Deploy this service behind HTTPS on a public hostname and standard port (`443` for HTTPS or `80`
   for HTTP). Hive Cloud calls external composition endpoints from a Cloudflare Worker, which
   requires a public hostname on a standard port and enforces a 60-second request timeout.
   (Self-hosted Hive can reach an internal URL on your private network.)
2. Open your Federation project in Hive Console and go to **Settings -> External Composition**.
3. Enter the endpoint URL ending in `/compose`, for example:

```
https://composition.example.com/compose
```

4. Enter the exact same value you set for the `SECRET` environment variable.
5. Save the settings and click **Test** in Hive Console to confirm Hive can reach `/compose` and
   verify signatures.

## Protocol Details

- Request: `POST /compose` with `Content-Type: application/json`, header `x-hive-signature-256`
  containing the hex-encoded HMAC-SHA256 of the raw request body, and a JSON array of
  `{ sdl, name, url }` subgraph objects.
- Success (`200`):

```json
{
  "type": "success",
  "result": {
    "supergraph": "...",
    "sdl": "..."
  }
}
```

- Failure (`200`):

```json
{
  "type": "failure",
  "result": {
    "errors": [
      {
        "message": "...",
        "source": "composition"
      }
    ]
  }
}
```

- Signature mismatch returns `401` with `ERR_INVALID_SIGNATURE`; empty body returns `400` with
  `ERR_EMPTY_BODY`; missing signature header returns `401`.
