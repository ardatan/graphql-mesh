import { createTenv, type ServeRunner, type Service } from '@e2e/tenv';
import { fetch } from '@whatwg-node/fetch';

type UpstreamReq = {
  method: string;
  url: string;
  body: string | null;
};

type RunCapture = {
  runner: ServeRunner;
  data: unknown;
  errors: unknown;
  productReqs: UpstreamReq[];
};

/**
 * Side-by-side Hive Gateway and Apollo Router for Connect entity `$batch` /
 * `$this`. Upstream request log is compared after normalizing query param order.
 */
describe('Connect entity $batch Hive vs Apollo Router', () => {
  jest.retryTimes(1);
  const { compose, serve, service } = createTenv(__dirname);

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

  it('N distinct refs + queryParams id: $batch.id -> one upstream GET with all ids', async () => {
    // Three review stubs => three Product keys in one gateway operation tick.
    // Mesh packs those into one subgraph `_entities(representations:[...])` (or same-subgraph
    // stub fills); Apollo Router Connectors `$batch` likewise lists all ids.
    // Either path must yield one upstream GET with id=1&id=2&id=3 (not 3 GETs).
    const query = /* GraphQL */ `
      {
        reviewsQp {
          id
          product {
            id
            name
          }
        }
      }
    `;
    const { hive, router } = await runBoth(query);
    expectRuntimesMatch(hive, router);

    expect(hive.productReqs).toHaveLength(1);
    expect(hive.productReqs[0].method).toBe('GET');
    const decoded = decodeURIComponent(hive.productReqs[0].url);
    expect(decoded).toContain('/products?');
    expect(decoded).toContain('id=1');
    expect(decoded).toContain('id=2');
    expect(decoded).toContain('id=3');
    expect(hive.data).toEqual({
      reviewsQp: [
        { id: 'r1', product: { id: '1', name: 'n-1' } },
        { id: 'r2', product: { id: '2', name: 'n-2' } },
        { id: 'r3', product: { id: '3', name: 'n-3' } },
      ],
    });
  }, 120_000);

  it('POST body ids: $batch.id -> one upstream POST with id list', async () => {
    const query = /* GraphQL */ `
      {
        reviewsBody {
          id
          product {
            id
            name
          }
        }
      }
    `;
    const { hive, router } = await runBoth(query);
    expectRuntimesMatch(hive, router);

    expect(hive.productReqs).toHaveLength(1);
    expect(hive.productReqs[0].method).toBe('POST');
    expect(hive.productReqs[0].url.split('?')[0]).toBe('/products/batch');
    expect(JSON.parse(String(hive.productReqs[0].body))).toEqual({ ids: ['x', 'y'] });
    expect(hive.data).toEqual({
      reviewsBody: [
        { id: 'r1', product: { id: 'x', name: 'n-x' } },
        { id: 'r2', product: { id: 'y', name: 'n-y' } },
      ],
    });
  }, 120_000);

  it('batch.maxSize 2 with 3 refs -> two upstream GETs', async () => {
    const query = /* GraphQL */ `
      {
        reviewsMax {
          id
          product {
            id
            name
          }
        }
      }
    `;
    const { hive, router } = await runBoth(query);
    expectRuntimesMatch(hive, router);

    expect(hive.productReqs).toHaveLength(2);
    const idsPerReq = hive.productReqs.map(r => {
      const params = new URLSearchParams(r.url.slice(r.url.indexOf('?') + 1));
      return params.getAll('id').sort();
    });
    expect(idsPerReq.map(ids => ids.length).sort()).toEqual([1, 2]);
    expect(idsPerReq.flat().sort()).toEqual(['a', 'b', 'c']);
    expect(hive.data).toEqual({
      reviewsMax: [
        { id: 'r1', product: { id: 'a', name: 'n-a' } },
        { id: 'r2', product: { id: 'b', name: 'n-b' } },
        { id: 'r3', product: { id: 'c', name: 'n-c' } },
      ],
    });
  }, 120_000);

  it('repeated key and missing key on $batch queryParams', async () => {
    const query = /* GraphQL */ `
      {
        reviewsDupNull {
          id
          product {
            id
            name
          }
        }
      }
    `;
    const { hive, router } = await runBoth(query);

    // Report mismatch clearly before failing the equality assert.
    if (JSON.stringify(hive.data) !== JSON.stringify(router.data)) {
      // eslint-disable-next-line no-console
      console.error('data mismatch', { hive: hive.data, router: router.data });
    }
    if (
      JSON.stringify(normalizeReqs(hive.productReqs)) !==
      JSON.stringify(normalizeReqs(router.productReqs))
    ) {
      // eslint-disable-next-line no-console
      console.error('upstream mismatch', {
        hive: normalizeReqs(hive.productReqs),
        router: normalizeReqs(router.productReqs),
      });
    }

    expectRuntimesMatch(hive, router);
    expect(hive.productReqs).toHaveLength(1);
    const decoded = decodeURIComponent(hive.productReqs[0].url);
    // Upstream list is unique-by-key; both stub slots still rematch to id=1.
    expect((decoded.match(/id=1/g) || []).length).toBe(1);
    expect(decoded).toContain('id=missing');
    // Stub path keeps the key object when upstream has no row; `name` is null.
    expect(hive.data).toEqual({
      reviewsDupNull: [
        { id: 'r1', product: { id: '1', name: 'n-1' } },
        { id: 'r2', product: { id: '1', name: 'n-1' } },
        { id: 'r3', product: { id: 'missing', name: null } },
      ],
    });
  }, 120_000);

  it('$this.id control: N distinct refs -> N upstream GETs', async () => {
    const query = /* GraphQL */ `
      {
        reviewsThis {
          id
          product {
            id
            name
          }
        }
      }
    `;
    const { hive, router } = await runBoth(query);
    expectRuntimesMatch(hive, router);

    expect(hive.productReqs).toHaveLength(3);
    expect(hive.productReqs.every(r => r.method === 'GET')).toBe(true);
    const paths = hive.productReqs.map(r => r.url.split('?')[0]).sort();
    expect(paths).toEqual(['/products-this/1', '/products-this/2', '/products-this/3']);
    expect(hive.data).toEqual({
      reviewsThis: [
        { id: 'r1', product: { id: '1', name: 'n-1' } },
        { id: 'r2', product: { id: '2', name: 'n-2' } },
        { id: 'r3', product: { id: '3', name: 'n-3' } },
      ],
    });
  }, 120_000);
});
