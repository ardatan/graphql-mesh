/**
 * HTTP subgraph measure for the response-tape experiment: BACKBONE object vs
 * Router QP under the same local HTTP conditions. Tape / Idea B/C numbers come
 * from the jest harness (packages/stitch/tests/backbone/tape/http-federation-measure.test.ts).
 */
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { beforeAll, describe, expect, test } from 'vitest';
import { buildSchema, parse } from 'graphql';
import { unifiedGraphHandler } from '@graphql-hive/router-runtime';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { buildHTTPExecutor } from '@graphql-tools/executor-http';
import { getStitchedSchemaFromSupergraphSdl } from '@graphql-tools/federation';
import { getBackboneExecutorBySchema } from '@graphql-tools/stitch';
import type { Executor } from '@graphql-tools/utils';
import { benchConfig } from '../benchConfig';
import { composeLocalSchemas } from './fixtures/composeLocalSchemas';
import { exampleOperation } from './fixtures/exampleOperation';
import { schema as accounts } from './fixtures/services/accounts/server';
import { schema as inventory } from './fixtures/services/inventory/server';
import { schema as products } from './fixtures/services/products/server';
import { schema as reviews } from './fixtures/services/reviews/server';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function listenGraphqlHttp(schema: any): Promise<{ url: string; close: () => Promise<void> }> {
  const localExecutor: Executor = createDefaultExecutor(schema);
  const server = createServer(async (req, res) => {
    const raw = await readBody(req);
    const body = JSON.parse(raw || '{}');
    const result = await localExecutor({
      document: parse(body.query || '', { noLocation: true }),
      variables: body.variables,
      operationName: body.operationName,
    });
    const payload = Buffer.from(JSON.stringify(result));
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': payload.length });
    res.end(payload);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address() as { port: number };
  return {
    url: `http://127.0.0.1:${addr.port}/graphql`,
    close: () => new Promise((resolve, reject) => server.close(err => (err ? reject(err) : resolve()))),
  };
}

describe('Federation HTTP (tape experiment)', () => {
  const services = { accounts, inventory, products, reviews };
  const closers: Array<() => Promise<void>> = [];
  let backboneHttp: Executor;
  let routerQp: Executor;
  let document: ReturnType<typeof parse>;

  beforeAll(async () => {
    const supergraphSdl = await composeLocalSchemas(services);
    document = parse(exampleOperation.query, { noLocation: true });
    const urls: Record<string, string> = {};
    for (const [name, schema] of Object.entries(services)) {
      const srv = await listenGraphqlHttp(schema);
      closers.push(srv.close);
      urls[name] = srv.url;
    }
    const stitched = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(cfg) {
        cfg.executor = buildHTTPExecutor({ endpoint: urls[cfg.name.toLowerCase()] });
      },
    });
    backboneHttp = getBackboneExecutorBySchema(stitched);
    const subgraphHttp = Object.fromEntries(
      Object.entries(urls).map(([name, url]) => [name, buildHTTPExecutor({ endpoint: url })]),
    );
    const { executor } = await unifiedGraphHandler({
      unifiedGraph: buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true }),
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute(subgraphName, executionRequest) {
        return subgraphHttp[subgraphName.toLowerCase()]!(executionRequest);
      },
    });
    routerQp = executor!;
  }, 120_000);

  test('BACKBONE object vs Router QP (HTTP subgraphs)', async ({ bench }) => {
    await bench.compare(
      bench('Stitching (backbone HTTP)', async () => {
        const response = await backboneHttp({
          document,
          operationName: exampleOperation.operationName,
          context: {},
        });
        expect((response as any).data).toEqual(exampleOperation.result.data);
      }),
      bench('Router QP (HTTP)', async () => {
        const response = await routerQp({
          document,
          operationName: exampleOperation.operationName,
          context: {},
        });
        expect((response as any).data).toEqual(exampleOperation.result.data);
      }),
      benchConfig,
    );
  });
});
