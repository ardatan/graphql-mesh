import { buildSchema, parse } from 'graphql';
import { describe, expect, test } from 'vitest';
import { createUnifiedGraphHandler } from '@graphql-hive/router-runtime';
import { createDefaultExecutor } from '@graphql-tools/delegate';
import { getStitchedSchemaFromSupergraphSdl } from '@graphql-tools/federation';
import { getBackboneExecutorBySchema } from '@graphql-tools/stitch';
import { ENTITY_REUSE_ENABLED } from '../benchConfig';
import { composeLocalSchemas } from './fixtures/composeLocalSchemas';
import { exampleOperation } from './fixtures/exampleOperation';
import { schema as accounts } from './fixtures/services/accounts/server';
import { schema as inventory } from './fixtures/services/inventory/server';
import { schema as products } from './fixtures/services/products/server';
import { schema as reviews } from './fixtures/services/reviews/server';

const SECONDS = Number(process.env.AB_SECONDS ?? 5);
const WARM_MS = Number(process.env.AB_WARM_MS ?? 1500);
const RUNS = Number(process.env.AB_RUNS ?? 5);

async function hzFor(exec: () => Promise<void>, ms: number) {
  const end = performance.now() + ms;
  let n = 0;
  while (performance.now() < end) {
    await exec();
    n++;
  }
  return (n / ms) * 1000;
}

describe('rewrite A/B', () => {
  test('sticky vs Router QP 0.0.64', async () => {
    const services = { accounts, inventory, products, reviews };
    const supergraphSdl = await composeLocalSchemas(services);
    const stitched = getStitchedSchemaFromSupergraphSdl({
      supergraphSdl,
      onSubschemaConfig(cfg) {
        const s = services[cfg.name.toLowerCase() as keyof typeof services];
        cfg.executor = createDefaultExecutor(s);
      },
    });
    const backbone = getBackboneExecutorBySchema(stitched);
    const handle = createUnifiedGraphHandler({ entityReuse: ENTITY_REUSE_ENABLED });
    const { executor: routerQp } = await handle({
      unifiedGraph: buildSchema(supergraphSdl, { assumeValid: true, assumeValidSDL: true }),
      getUnifiedGraphSDL: () => supergraphSdl,
      onSubgraphExecute(name, req) {
        const s = services[name.toLowerCase() as keyof typeof services];
        return createDefaultExecutor(s)(req);
      },
    });
    const document = parse(exampleOperation.query, { noLocation: true });
    const op = exampleOperation.operationName;
    const meshOnce = async () => {
      const r: any = await backbone({ document, operationName: op, context: {} });
      if (r?.errors?.length) throw new Error(String(r.errors[0]));
    };
    const routerOnce = async () => {
      const r: any = await routerQp!({ document, operationName: op, context: {} });
      if (r?.errors?.length) throw new Error(String(r.errors[0]));
    };
    expect((await backbone({ document, operationName: op, context: {} })).data).toEqual(
      exampleOperation.result.data,
    );
    expect((await routerQp!({ document, operationName: op, context: {} })).data).toEqual(
      exampleOperation.result.data,
    );
    await hzFor(meshOnce, WARM_MS);
    await hzFor(routerOnce, WARM_MS);
    const meshHz: number[] = [];
    const routerHz: number[] = [];
    for (let i = 0; i < RUNS; i++) {
      meshHz.push(await hzFor(meshOnce, SECONDS * 1000));
      routerHz.push(await hzFor(routerOnce, SECONDS * 1000));
    }
    const med = (a: number[]) => [...a].sort((x, y) => x - y)[Math.floor(a.length / 2)]!;
    const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
    console.log(
      JSON.stringify(
        {
          label: process.env.AB_LABEL ?? 'run',
          meshHz: meshHz.map(x => +x.toFixed(1)),
          routerHz: routerHz.map(x => +x.toFixed(1)),
          meshMed: +med(meshHz).toFixed(1),
          meshMean: +mean(meshHz).toFixed(1),
          routerMed: +med(routerHz).toFixed(1),
          ratioMed: +(med(routerHz) / med(meshHz)).toFixed(3),
        },
        null,
        2,
      ),
    );
  }, 600_000);
});
