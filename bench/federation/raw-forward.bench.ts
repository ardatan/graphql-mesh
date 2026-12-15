import { buildSchema, parse } from 'graphql';
import { expect, test } from 'vitest';
import { requestRawResponse } from '@graphql-tools/executor-common';
import { buildHTTPExecutor } from '@graphql-tools/executor-http';
import { getBackboneExecutorBySchema, stitchSchemas } from '@graphql-tools/stitch';
import type { ExecutionResult } from '@graphql-tools/utils';
import { benchConfig } from '../benchConfig';

const document = parse('{ catalog { id total products { id name price } } }');
const schema = buildSchema(`
  type Query { catalog: Catalog! }
  type Catalog { id: ID!, total: Int!, products: [Product!]! }
  type Product { id: ID!, name: String!, price: Float! }
`);
const encoder = new TextEncoder();

// Match the Gateway HTTP fixture. Keep subgraph work and network latency out
// of the measurement, but include consuming the HTTP body and producing bytes.
for (const [size, count] of [
  ['6 KB', 128],
  ['600 KB', 11_500],
  ['6 MB', 110_000],
] as const) {
  test(`Single subgraph, ${size}`, async ({ bench }) => {
    const products = Array.from({ length: count }, (_, i) => ({
      id: String(i + 1),
      name: `Product ${i + 1}`,
      price: i + 0.25,
    }));
    const json = JSON.stringify({ data: { catalog: { id: 'c1', total: count, products } } });
    const bytes = encoder.encode(json);
    let calls = 0;
    const executor = buildHTTPExecutor({
      fetch: async () => {
        calls++;
        return new Response(bytes, { headers: { 'content-type': 'application/json' } });
      },
    });
    const execute = getBackboneExecutorBySchema(
      stitchSchemas({ subschemas: [{ schema, executor }] }),
    );

    async function run(raw: boolean, check = false) {
      const request = { document, context: {} };
      const result = (await execute(
        raw ? requestRawResponse(request) : request,
      )) as ExecutionResult & {
        stringify?: (result: ExecutionResult) => Uint8Array;
      };
      const output = result.stringify
        ? result.stringify(result)
        : encoder.encode(JSON.stringify(result));
      if (check) {
        expect(typeof result.stringify === 'function').toBe(raw);
        expect(output).toBeInstanceOf(Uint8Array);
      }
      return output;
    }

    // A silent fallback would benchmark the same path twice. Check the
    // serializer and exact response before timing either arm.
    const decoder = new TextDecoder();
    expect(decoder.decode(await run(false, true))).toBe(json);
    expect(decoder.decode(await run(true, true))).toBe(json);
    expect(calls).toBe(2);
    await bench.compare(
      bench(`${size} / regular`, () => run(false)),
      bench(`${size} / raw forward`, () => run(true)),
      benchConfig,
    );
  });
}
