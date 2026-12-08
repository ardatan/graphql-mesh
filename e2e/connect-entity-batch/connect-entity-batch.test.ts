import { setupConnectEntityBatchE2E } from './harness.js';

/**
 * Side-by-side Hive Gateway and Apollo Router for Connect entity `$batch` /
 * `$this`. Upstream request log is compared after normalizing query param order.
 */
describe('Connect entity $batch Hive vs Apollo Router', () => {
  const { runBoth, expectRuntimesMatch, normalizeReqs } = setupConnectEntityBatchE2E(__dirname);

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
