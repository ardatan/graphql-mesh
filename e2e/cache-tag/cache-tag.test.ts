import { createTenv } from '@e2e/tenv';
import { fetch } from '@whatwg-node/fetch';

/**
 * Federation @cacheTag through Mesh Compose + response-cache plugin over real HTTP
 * subgraphs: entity tags, root-field $args tags, list tags, and tag invalidation.
 */
const { compose, serve, service } = createTenv(__dirname);

async function startGraph() {
  const products = await service('products');
  const reviews = await service('reviews');
  const { output, result: sdl } = await compose({
    services: [products, reviews],
    output: 'graphql',
  });
  const gw = await serve({ supergraph: output });
  return { products, reviews, output, sdl, gw };
}

async function invalidateTags(port: number, tags: string[]) {
  const res = await fetch(`http://localhost:${port}/invalidate-cache-tags`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ tags }),
  });
  expect(res.status).toBe(200);
  return res.json();
}

it('Mesh Compose propagates @cacheTag as join__directive + cacheTag link', async () => {
  await using products = await service('products');
  await using reviews = await service('reviews');
  const { result: sdl } = await compose({
    services: [products, reviews],
    output: 'graphql',
  });

  expect(sdl).toContain('@link(url: "https://specs.apollo.dev/cacheTag/v0.1", for: EXECUTION)');
  expect(sdl).toMatch(/name: "cacheTag"/);
  expect(sdl).toMatch(/product-\{\$key\.sku\}/);
  expect(sdl).toMatch(/query-product-\{\$args\.sku\}/);
  expect(sdl).toMatch(/products-list/);
  expect(sdl).toMatch(/reviews-\{\$key\.sku\}/);
});

it('caches entity and root-field tags then invalidates by tag', async () => {
  const { products, reviews, gw } = await startGraph();
  await using _p = products;
  await using _r = reviews;
  await using _g = gw;

  const productQuery = /* GraphQL */ `
    {
      product(sku: "ABC") {
        name
        reviews
      }
    }
  `;

  const miss = await gw.execute({ query: productQuery });
  expect(miss.errors).toBeUndefined();
  expect(miss.data).toEqual({
    product: { name: 'Widget-ABC-v1', reviews: ['Great-ABC-v1'] },
  });
  expect(miss.extensions?.responseCache).toMatchObject({
    hit: false,
    didCache: true,
  });

  const hit = await gw.execute({ query: productQuery });
  expect(hit.data).toEqual(miss.data);
  expect(hit.extensions?.responseCache).toMatchObject({ hit: true });

  // Invalidate via the reviews-only entity tag; products name stays v1 until renamed.
  await invalidateTags(gw.port, ['reviews-ABC']);

  const afterReviewsTag = await gw.execute({ query: productQuery });
  expect(afterReviewsTag.extensions?.responseCache).toMatchObject({
    hit: false,
    didCache: true,
  });
  expect(afterReviewsTag.data).toEqual({
    product: { name: 'Widget-ABC-v1', reviews: ['Great-ABC-v1'] },
  });

  // Root-field $args tag invalidation
  await invalidateTags(gw.port, ['query-product-ABC']);
  const afterArgsTag = await gw.execute({ query: productQuery });
  expect(afterArgsTag.extensions?.responseCache).toMatchObject({
    hit: false,
    didCache: true,
  });
});

it('mutation returning a tagged entity invalidates shared entity tags', async () => {
  const { products, reviews, gw } = await startGraph();
  await using _p = products;
  await using _r = reviews;
  await using _g = gw;

  const productQuery = /* GraphQL */ `
    {
      product(sku: "ABC") {
        name
        reviews
      }
    }
  `;
  const listQuery = /* GraphQL */ `
    {
      products {
        sku
        name
      }
    }
  `;

  expect((await gw.execute({ query: productQuery })).extensions?.responseCache).toMatchObject({
    hit: false,
    didCache: true,
  });
  expect((await gw.execute({ query: productQuery })).extensions?.responseCache).toMatchObject({
    hit: true,
  });

  expect((await gw.execute({ query: listQuery })).extensions?.responseCache).toMatchObject({
    hit: false,
    didCache: true,
  });
  expect((await gw.execute({ query: listQuery })).extensions?.responseCache).toMatchObject({
    hit: true,
  });

  const mut = await gw.execute({
    query: /* GraphQL */ `
      mutation {
        renameProduct(sku: "ABC", name: "Widget-ABC-v2") {
          name
        }
      }
    `,
  });
  expect(mut.errors).toBeUndefined();
  expect(mut.data).toEqual({ renameProduct: { name: 'Widget-ABC-v2' } });

  // Entity tags on Product (product-ABC + catalog) should drop both the single
  // product response and the products-list response that shared catalog/product tags.
  const afterMutProduct = await gw.execute({ query: productQuery });
  expect(afterMutProduct.data).toEqual({
    product: { name: 'Widget-ABC-v2', reviews: ['Great-ABC-v1'] },
  });
  expect(afterMutProduct.extensions?.responseCache).toMatchObject({
    hit: false,
    didCache: true,
  });

  const afterMutList = await gw.execute({ query: listQuery });
  expect(afterMutList.extensions?.responseCache).toMatchObject({
    hit: false,
    didCache: true,
  });
  expect(afterMutList.data).toEqual({
    products: [
      { sku: 'ABC', name: 'Widget-ABC-v2' },
      { sku: 'XYZ', name: 'Gadget-XYZ-v1' },
    ],
  });
});

it('reviews subgraph entity tag invalidates a federated product response', async () => {
  const { products, reviews, gw } = await startGraph();
  await using _p = products;
  await using _r = reviews;
  await using _g = gw;

  const productQuery = /* GraphQL */ `
    {
      product(sku: "XYZ") {
        name
        reviews
      }
    }
  `;

  expect((await gw.execute({ query: productQuery })).extensions?.responseCache).toMatchObject({
    didCache: true,
    hit: false,
  });
  expect((await gw.execute({ query: productQuery })).extensions?.responseCache).toMatchObject({
    hit: true,
  });

  const mut = await gw.execute({
    query: /* GraphQL */ `
      mutation {
        bumpReview(sku: "XYZ", body: "Solid-XYZ-v2") {
          sku
          reviews
        }
      }
    `,
  });
  expect(mut.errors).toBeUndefined();
  expect(mut.data).toEqual({
    bumpReview: { sku: 'XYZ', reviews: ['Solid-XYZ-v2'] },
  });

  const after = await gw.execute({ query: productQuery });
  expect(after.data).toEqual({
    product: { name: 'Gadget-XYZ-v1', reviews: ['Solid-XYZ-v2'] },
  });
  expect(after.extensions?.responseCache).toMatchObject({
    hit: false,
    didCache: true,
  });
});
