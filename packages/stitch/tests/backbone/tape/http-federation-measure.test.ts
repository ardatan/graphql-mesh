/**
 * HTTP federation measure (not a CI gate). Serves the federation fixture
 * subgraphs over real HTTP with buildHTTPExecutor so tape / raw-hop can consume
 * response bytes without stringify of in-process objects.
 *
 * Prints JSON lines for internal/tape-experiment.md. Enable with:
 *   TAPE_HTTP_MEASURE=1 yarn jest .../http-federation-measure.test.ts
 */
import { createServer } from 'node:http';
import type { IncomingMessage } from 'node:http';
import { performance } from 'node:perf_hooks';
import { buildSchema, parse, type GraphQLSchema } from 'graphql';
import { unifiedGraphHandler } from '@graphql-hive/router-runtime';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { buildHTTPExecutor } from '@graphql-tools/executor-http';
import { getStitchedSchemaFromSupergraphSdl } from '@graphql-tools/federation';
import { getBackboneExecutorBySchema } from '@graphql-tools/stitch';
import type { Executor } from '@graphql-tools/utils';
import { composeLocalSchemas } from '../../../../../bench/federation/fixtures/composeLocalSchemas';
import { exampleOperation } from '../../../../../bench/federation/fixtures/exampleOperation';
import { schema as accounts } from '../../../../../bench/federation/fixtures/services/accounts/server';
import { schema as inventory } from '../../../../../bench/federation/fixtures/services/inventory/server';
import { schema as products } from '../../../../../bench/federation/fixtures/services/products/server';
import { schema as reviews } from '../../../../../bench/federation/fixtures/services/reviews/server';
import {
  resetTapeExperimentFlags,
  setNarrowTapeEnabled,
  setRawHopOptIn,
  setWrittenResultEnabled,
} from '../../../src/backbone/tape/flags';

const RUN = process.env.TAPE_HTTP_MEASURE === '1';

type Mode = 'object' | 'raw-hop' | 'written' | 'tape' | 'router-qp';

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', c => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

/**
 * Minimal GraphQL HTTP server. Uses createDefaultExecutor (same as the
 * in-process federation bench) so Apollo subgraph schemas do not hit a second
 * graphql package copy via graphql.execute.
 */
async function listenGraphqlHttp(
  schema: GraphQLSchema,
): Promise<{ url: string; close: () => Promise<void> }> {
  const localExecutor: Executor = createDefaultExecutor(schema);
  const server = createServer(async (req, res) => {
    try {
      if (req.method === 'POST') {
        const raw = await readBody(req);
        const body = JSON.parse(raw || '{}') as {
          query?: string;
          variables?: Record<string, unknown>;
          operationName?: string;
        };
        const result = await localExecutor({
          document: parse(body.query || '', { noLocation: true }),
          variables: body.variables,
          operationName: body.operationName,
        });
        const payload = Buffer.from(JSON.stringify(result));
        res.writeHead(200, {
          'content-type': 'application/json',
          'content-length': payload.length,
        });
        res.end(payload);
        return;
      }
      res.writeHead(404);
      res.end();
    } catch (err) {
      const payload = Buffer.from(
        JSON.stringify({
          errors: [{ message: err instanceof Error ? err.message : String(err) }],
        }),
      );
      res.writeHead(500, { 'content-type': 'application/json' });
      res.end(payload);
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === 'string') {
    throw new Error('no address');
  }
  return {
    url: `http://127.0.0.1:${addr.port}/graphql`,
    close: () =>
      new Promise((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
      }),
  };
}

(RUN ? describe : describe.skip)('HTTP federation tape measure', () => {
  const services = { accounts, inventory, products, reviews };
  const closers: Array<() => Promise<void>> = [];
  let backboneObject: ReturnType<typeof getBackboneExecutorBySchema>;
  let backboneHttp: ReturnType<typeof getBackboneExecutorBySchema>;
  let routerQp: any;
  let document: ReturnType<typeof parse>;

  beforeAll(async () => {
    const supergraphSdl = await composeLocalSchemas(services);
    document = parse(exampleOperation.query, { noLocation: true });

    // In-process baseline (object hops) — same as federation.bench BACKBONE cell.
    const stitchedLocal = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(cfg) {
        const s = services[cfg.name.toLowerCase() as keyof typeof services];
        cfg.executor = createDefaultExecutor(s);
      },
    });
    backboneObject = getBackboneExecutorBySchema(stitchedLocal);

    // Real HTTP subgraphs + HTTP executor (raw bytes available).
    const urls: Record<string, string> = {};
    for (const [name, schema] of Object.entries(services)) {
      const srv = await listenGraphqlHttp(schema);
      closers.push(srv.close);
      urls[name] = srv.url;
    }
    const stitchedHttp = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(cfg) {
        const url = urls[cfg.name.toLowerCase()];
        if (!url) throw new Error(`no url for ${cfg.name}`);
        cfg.executor = buildHTTPExecutor({ endpoint: url });
      },
    });
    backboneHttp = getBackboneExecutorBySchema(stitchedHttp);

    const subgraphHttp = Object.fromEntries(
      Object.entries(urls).map(([name, url]) => [name, buildHTTPExecutor({ endpoint: url })]),
    );
    try {
      const { executor } = await unifiedGraphHandler({
        unifiedGraph: buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true }),
        getUnifiedGraphSDL: () => supergraphSdl,
        onSubgraphExecute(subgraphName, executionRequest) {
          const ex = subgraphHttp[subgraphName.toLowerCase()];
          if (!ex) throw new Error(`no executor ${subgraphName}`);
          return ex(executionRequest);
        },
      });
      routerQp = executor;
    } catch (err) {
      // Jest CJS cannot load router-runtime's dynamic import without
      // --experimental-vm-modules; vitest bench covers Router QP instead.
      // eslint-disable-next-line no-console
      console.log(
        JSON.stringify({
          routerQpSkipped: true,
          reason: err instanceof Error ? err.message : String(err),
        }),
      );
      routerQp = null;
    }
  }, 120_000);

  afterAll(async () => {
    resetTapeExperimentFlags();
    for (const close of closers) {
      await close();
    }
  });

  afterEach(() => {
    resetTapeExperimentFlags();
  });

  async function runMode(mode: Mode, reps = 3) {
    const WARM = 50;
    const ITER = Number(process.env.BENCH_ITERS || 400);
    const exec =
      mode === 'router-qp'
        ? routerQp
        : mode === 'object' && process.env.TAPE_HTTP_LOCAL === '1'
          ? backboneObject
          : backboneHttp;

    const applyFlags = () => {
      resetTapeExperimentFlags();
      if (mode === 'tape') {
        setNarrowTapeEnabled(true);
      } else if (mode === 'raw-hop') {
        setRawHopOptIn(true);
      } else if (mode === 'written') {
        setWrittenResultEnabled(true);
      }
    };

    const invoke = async () => {
      applyFlags();
      const response = await exec({
        document,
        operationName: exampleOperation.operationName,
        context: {},
      });
      // Prefer stringify path when present (Idea C / tape) so we do not force
      // an eager data parse before checking bytes (then parse once for assert).
      const s = (response as { stringify?: () => Uint8Array | string })?.stringify;
      if (typeof s === 'function') {
        const bytes = s.call(response);
        const text = typeof bytes === 'string' ? bytes : new TextDecoder().decode(bytes);
        const parsed = JSON.parse(text);
        expect(parsed.data).toEqual(exampleOperation.result.data);
        return;
      }
      expect((response as { data?: unknown }).data).toEqual(exampleOperation.result.data);
    };

    for (let i = 0; i < WARM; i++) {
      await invoke();
    }
    const rows = [];
    for (let r = 1; r <= reps; r++) {
      const t0 = performance.now();
      for (let i = 0; i < ITER; i++) {
        await invoke();
      }
      const ms = performance.now() - t0;
      const hz = (ITER / ms) * 1000;
      const usPerOp = (ms / ITER) * 1000;
      const row = { mode, rep: r, iters: ITER, hz: +hz.toFixed(2), usPerOp: +usPerOp.toFixed(2) };
      // eslint-disable-next-line no-console
      console.log(JSON.stringify(row));
      rows.push(row);
    }
    const meanHz = rows.reduce((s, x) => s + x.hz, 0) / rows.length;
    // eslint-disable-next-line no-console
    console.log(JSON.stringify({ mode, meanHz: +meanHz.toFixed(2) }));
    return meanHz;
  }

  it('measures object / raw-hop / written / tape / router-qp over HTTP', async () => {
    const objectHz = await runMode('object');
    const rawHz = await runMode('raw-hop');
    const writtenHz = await runMode('written');
    let tapeHz = 0;
    try {
      tapeHz = await runMode('tape');
    } catch (err) {
      // eslint-disable-next-line no-console
      console.log(
        JSON.stringify({
          tapeFailed: true,
          reason: err instanceof Error ? err.message : String(err),
        }),
      );
    }
    let routerHz = 0;
    if (routerQp) {
      routerHz = await runMode('router-qp');
    }
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        summary: {
          objectHz: +objectHz.toFixed(2),
          rawHopHz: +rawHz.toFixed(2),
          writtenHz: +writtenHz.toFixed(2),
          tapeHz: +tapeHz.toFixed(2),
          routerQpHz: routerHz ? +routerHz.toFixed(2) : null,
          tapeOverObject: tapeHz ? +(tapeHz / objectHz).toFixed(3) : null,
          rawOverObject: +(rawHz / objectHz).toFixed(3),
          writtenOverObject: +(writtenHz / objectHz).toFixed(3),
          objectOverRouter: routerHz ? +(objectHz / routerHz).toFixed(3) : null,
          tapeOverRouter: routerHz && tapeHz ? +(tapeHz / routerHz).toFixed(3) : null,
        },
      }),
    );
    expect(objectHz).toBeGreaterThan(0);
  }, 600_000);
});
