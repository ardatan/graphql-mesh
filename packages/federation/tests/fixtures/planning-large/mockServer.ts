import { readdirSync, readFileSync } from 'node:fs';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo, Socket } from 'node:net';
import { join } from 'node:path';
import { parse } from 'graphql';
import { createYoga } from 'graphql-yoga';
import { buildSubgraphSchema } from '@apollo/subgraph';
import { buildMockResolvers, ensureQuery } from './mockResolvers.js';

export const PLANNING_LARGE_TRACE_DELAY_MS = 50;
export const PLANNING_LARGE_TRACE_RUNS = 3;
export const PLANNING_LARGE_SUBGRAPH_ORIGIN = 'http://0.0.0.0:4200';

export type TracedFetch = {
  start: number;
  end: number;
  subgraph: string;
};

export type PlanTrace = {
  fetches: number;
  subgraphs: number;
  depth: number;
};

type YogaApp = ReturnType<typeof createYoga>;

export type PlanningLargeSubgraphServer = {
  subgraphCount: number;
  port: number;
  url: string;
  startTrace: (delayMs?: number) => void;
  stopTrace: () => TracedFetch[];
  close: () => Promise<void>;
};

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function subgraphName(path: string): string {
  return path.replace(/^\/ecommerce\//, '');
}

export function sequentialDepth(fetches: readonly TracedFetch[]): number {
  const ordered = [...fetches].sort((a, b) => a.start - b.start);
  const depths: number[] = [];
  let depth = 0;
  for (let i = 0; i < ordered.length; i++) {
    let d = 1;
    for (let j = 0; j < i; j++) {
      if (ordered[j]!.end <= ordered[i]!.start && depths[j]! + 1 > d) {
        d = depths[j]! + 1;
      }
    }
    depths.push(d);
    depth = Math.max(depth, d);
  }
  return depth;
}

export function bestTrace(runs: readonly PlanTrace[]): PlanTrace | null {
  let best: PlanTrace | null = null;
  for (const run of runs) {
    if (best === null || run.depth < best.depth) {
      best = run;
    }
  }
  return best;
}

export async function startPlanningLargeSubgraphs(
  subgraphDir: string,
): Promise<PlanningLargeSubgraphServer> {
  const yogas = new Map<string, YogaApp>();
  for (const file of readdirSync(subgraphDir).filter(f => f.endsWith('.graphql'))) {
    const name = file.replace(/\.graphql$/, '');
    const sdl = ensureQuery(readFileSync(join(subgraphDir, file), 'utf8'));
    const bare = buildSubgraphSchema([{ typeDefs: parse(sdl) }]);
    const schema = buildSubgraphSchema([
      { typeDefs: parse(sdl), resolvers: buildMockResolvers(bare) },
    ]);
    const path = `/ecommerce/${name}`;
    yogas.set(path, createYoga({ schema, logging: false, graphqlEndpoint: path }));
  }

  let tracing = false;
  let delayMs = 0;
  let recorded: TracedFetch[] = [];

  const server: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = req.url || '/';
    const path = url.split('?')[0]!;
    if (req.method === 'POST' && path === '/_trace/start') {
      const params = new URL(url, 'http://127.0.0.1').searchParams;
      delayMs = Number(params.get('delay_ms') || '0') || 0;
      recorded = [];
      tracing = true;
      res.writeHead(200);
      res.end('ok');
      return;
    }
    if (req.method === 'POST' && path === '/_trace/stop') {
      tracing = false;
      delayMs = 0;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(recorded));
      return;
    }
    const yoga = yogas.get(path);
    if (!yoga) {
      res.writeHead(404);
      res.end('missing ' + path);
      return;
    }
    const start = performance.now();
    const finish = () => {
      if (tracing) {
        recorded.push({
          start,
          end: performance.now(),
          subgraph: subgraphName(path),
        });
      }
    };
    res.on('finish', finish);
    const run = async () => {
      if (delayMs > 0) {
        await sleep(delayMs);
      }
      return yoga(req, res);
    };
    void run().catch(() => {
      if (!res.headersSent) {
        res.writeHead(500);
      }
      if (!res.writableEnded) {
        res.end();
      }
    });
  });

  // The next planning-large execute rebuilds the plan synchronously for several
  // seconds. Node's default 5s keep-alive timeout would close the idle sockets
  // from the previous execute while that plan is still running, and the client
  // then reads ECONNRESET on the next subgraph POST.
  server.keepAliveTimeout = 0;

  const sockets = new Set<Socket>();
  server.on('connection', socket => {
    sockets.add(socket);
    socket.once('close', () => {
      sockets.delete(socket);
    });
  });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve());
  });

  const address = server.address() as AddressInfo;

  return {
    subgraphCount: yogas.size,
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    startTrace(nextDelayMs = PLANNING_LARGE_TRACE_DELAY_MS) {
      delayMs = nextDelayMs;
      recorded = [];
      tracing = true;
    },
    stopTrace() {
      tracing = false;
      delayMs = 0;
      return recorded;
    },
    close() {
      for (const socket of sockets) {
        socket.destroy();
      }
      server.closeAllConnections();
      return new Promise((resolve, reject) => {
        server.close(err => (err ? reject(err) : resolve()));
      });
    },
  };
}

export function traceFromFetches(fetches: readonly TracedFetch[]): PlanTrace {
  return {
    fetches: fetches.length,
    subgraphs: new Set(fetches.map(f => f.subgraph)).size,
    depth: sequentialDepth(fetches),
  };
}
