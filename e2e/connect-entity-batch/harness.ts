import { createTenv, type ServeRunner, type Service } from '@e2e/tenv';
import { fetch } from '@whatwg-node/fetch';

export type UpstreamReq = {
  method: string;
  url: string;
  body: string | null;
};

export type RunCapture = {
  runner: ServeRunner;
  data: unknown;
  errors: unknown;
  productReqs: UpstreamReq[];
};

/** Shared Hive Gateway + Router compose/serve helpers for entity `$batch` e2e. */
export function setupConnectEntityBatchE2E(dirname: string) {
  jest.retryTimes(1);
  const { compose, serve, service } = createTenv(dirname);

  let upstream: Service;
  let supergraph: string;

  beforeAll(async () => {
    upstream = await service('upstream');
    const composition = await compose({
      services: [upstream],
      output: 'graphql',
    });
    supergraph = composition.output;
  }, 120_000);

  async function resetRequests() {
    await fetch(`http://127.0.0.1:${upstream.port}/_reset`, { method: 'POST' });
  }

  async function requests(): Promise<UpstreamReq[]> {
    const res = await fetch(`http://127.0.0.1:${upstream.port}/_requests`);
    return res.json() as Promise<UpstreamReq[]>;
  }

  function productReqsOnly(all: UpstreamReq[]): UpstreamReq[] {
    return all.filter(
      r =>
        r.url.startsWith('/products') ||
        r.url.startsWith('/products-this/') ||
        r.url.startsWith('/products/batch') ||
        r.url.split('?')[0] === '/products' ||
        r.url.split('?')[0] === '/products/batch',
    );
  }

  /** Sort repeated query values so Hive/Router encoding order does not flake. */
  function normalizeReq(req: UpstreamReq): UpstreamReq {
    const q = req.url.indexOf('?');
    if (q < 0) {
      return {
        method: req.method,
        url: req.url,
        body: normalizeBody(req.body),
      };
    }
    const path = req.url.slice(0, q);
    const params = new URLSearchParams(req.url.slice(q + 1));
    const keys = [...new Set([...params.keys()])].sort();
    const next = new URLSearchParams();
    for (const key of keys) {
      for (const value of params.getAll(key).sort()) {
        next.append(key, value);
      }
    }
    const search = next.toString();
    return {
      method: req.method,
      url: search ? `${path}?${search}` : path,
      body: normalizeBody(req.body),
    };
  }

  function normalizeBody(body: string | null): string | null {
    if (body == null || body === '') {
      return null;
    }
    try {
      const parsed = JSON.parse(body);
      return JSON.stringify(parsed);
    } catch {
      return body;
    }
  }

  function normalizeReqs(reqs: UpstreamReq[]): UpstreamReq[] {
    return reqs.map(normalizeReq).sort((a, b) => {
      const left = `${a.method} ${a.url} ${a.body ?? ''}`;
      const right = `${b.method} ${b.url} ${b.body ?? ''}`;
      return left.localeCompare(right);
    });
  }

  async function runOn(runner: ServeRunner, query: string): Promise<RunCapture> {
    await resetRequests();
    const { execute } = await serve({
      runner,
      supergraph,
    });
    const result = await execute({ query });
    const all = await requests();
    return {
      runner,
      data: result.data ?? null,
      errors: result.errors ?? null,
      productReqs: productReqsOnly(all),
    };
  }

  async function runBoth(query: string): Promise<{ hive: RunCapture; router: RunCapture }> {
    const hive = await runOn('hive', query);
    const router = await runOn('apollo-router', query);
    return { hive, router };
  }

  function expectRuntimesMatch(hive: RunCapture, router: RunCapture) {
    expect(hive.errors).toBeFalsy();
    expect(router.errors).toBeFalsy();
    expect(hive.data).toEqual(router.data);
    expect(normalizeReqs(hive.productReqs)).toEqual(normalizeReqs(router.productReqs));
  }

  return { runBoth, expectRuntimesMatch, normalizeReqs };
}
