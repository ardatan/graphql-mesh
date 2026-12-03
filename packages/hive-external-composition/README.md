# `@graphql-mesh/hive-external-composition`

Hive Console external composition service powered by GraphQL Mesh.

Hive's default built-in composition does not support the Federation `@link` versions and Connectors
directives emitted by Mesh (such as `connect/v0.4` and `federation/v2.14`). Deploy this service in
your own infrastructure and register its `/compose` URL in Hive Console so Hive composes your
subgraphs through the same Mesh composition pipeline used by `mesh compose`.

## Endpoints

- `POST /compose` - Receives Hive's JSON array of `{ sdl, name, url }` subgraphs, verifies
  `x-hive-signature-256` (HMAC-SHA256 hex digest over the raw request body), composes through Mesh,
  and returns Hive's external composition JSON response.
- `GET /health` - Returns HTTP `200` with `{"status":"ok"}` for readiness and liveness probes.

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

Or embed the server programmatically:

```ts
import { createExternalCompositionServer } from '@graphql-mesh/hive-external-composition'

const server = createExternalCompositionServer({
  secret: process.env.SECRET!,
  port: 3069
})

server.listen(3069, '0.0.0.0')
```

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
