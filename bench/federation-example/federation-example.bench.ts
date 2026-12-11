/**
 * Port of Hive Gateway `e2e/federation-example/federation-example.bench.ts`.
 * HTTP load against `@graphql-hive/gateway` (Stitching vs Router QP).
 * Package-level Stitching vs Apollo Gateway: `bench/federation/federation.bench.ts`.
 */
import path from 'node:path';
import { beforeAll, describe, expect, test } from 'vitest';
import { fetch } from '@whatwg-node/fetch';
import { createTenv } from '../../e2e/utils/tenv';
import { benchConfig, ENTITY_REUSE_ENABLED } from '../benchConfig';
import { exampleOperation } from '../federation/fixtures/exampleOperation';

const suiteDir = path.join(process.cwd(), 'bench/federation-example');

describe('Gateway', () => {
  const { service, serve, composeWithApollo } = createTenv(suiteDir);

  let toolsGw: Awaited<ReturnType<typeof serve>>;
  let routerGw: Awaited<ReturnType<typeof serve>>;
  let body: string;

  beforeAll(async () => {
    const accounts = await service('accounts');
    const inventory = await service('inventory');
    const products = await service('products');
    const reviews = await service('reviews');
    const { output } = await composeWithApollo({
      services: [accounts, inventory, products, reviews],
    });

    // Hive GW w/ Stitching uses Mesh stitch entity reuse (on by default for queries).
    toolsGw = await serve({
      supergraph: output,
      env: {
        FORK: 1,
        NODE_ENV: 'production',
      },
    });

    // Hive GW w/ Router QP: opt-in entity reuse via Gateway #2816 CLI flag so the
    // sticky Hive GW Stitching / Router QP ratio compares fair runtimes.
    routerGw = await serve({
      supergraph: output,
      env: {
        FORK: 1,
        NODE_ENV: 'production',
        HIVE_ROUTER_RUNTIME: 1,
        ...(ENTITY_REUSE_ENABLED ? { HIVE_ROUTER_RUNTIME_ENTITY_REUSE: 1 } : {}),
      },
    });

    body = JSON.stringify({ query: exampleOperation.query });
  });

  async function hit(port: number, hostname: string) {
    const response = await fetch(`http://${hostname || 'localhost'}:${port}/graphql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body,
    });
    const data = await response.json();
    expect(data).toEqual(exampleOperation.result);
  }

  test('Hive GW Stitching vs Router QP', async ({ bench }) => {
    await bench.compare(
      bench('Hive GW w/ Stitching', () => hit(toolsGw.port, toolsGw.hostname)),
      bench('Hive GW w/ Router QP', () => hit(routerGw.port, routerGw.hostname)),
      benchConfig,
    );
  });
});
