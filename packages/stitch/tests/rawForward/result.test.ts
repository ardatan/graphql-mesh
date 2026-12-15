import { buildSchema, parse } from 'graphql';
import { requestRawResponse, wantsRawResponse } from '@graphql-tools/executor-common';
import { buildHTTPExecutor } from '@graphql-tools/executor-http';
import type { ExecutionResult } from '@graphql-tools/utils';
import { getBackboneExecutorBySchema, stitchSchemas } from '../../src/index.js';

const body = '{ "data": { "product": { "id": "1", "name": "Lamp" } } }';
async function run(text = body, optIn = true, query = '{ product { id name } }') {
  let calls = 0;
  let raw = false;
  const http = buildHTTPExecutor({
    fetch: async () => {
      calls++;
      return new Response(text, { headers: { 'content-type': 'application/json' } });
    },
  });
  const schema = stitchSchemas({
    subschemas: [
      {
        schema: buildSchema(
          'type Query { product: Product } type Product { id: ID! name: String }',
        ),
        executor(request) {
          raw = wantsRawResponse(request);
          return http(request);
        },
      },
    ],
  });
  const request = { document: parse(query), context: {} };
  const result = (await getBackboneExecutorBySchema(schema)(
    optIn ? requestRawResponse(request) : request,
  )) as ExecutionResult & { stringify?: (target: ExecutionResult) => Uint8Array | string };
  expect(calls).toBe(1);
  return { result, raw };
}

it('forwards the original bytes until a reader changes the data', async () => {
  const { result, raw } = await run();
  expect(raw).toBe(true);
  expect(result.stringify?.(result)).toBeInstanceOf(Uint8Array);
  expect(String(result.stringify?.(result))).toBe(body);
  result.data = { product: null };
  expect(result.stringify?.(result)).toBe('{"data":{"product":null}}');
});
it('leaves ordinary requests alone', async () => {
  const { result, raw } = await run(body, false);
  expect(raw).toBe(false);
  expect(result.stringify).toBeUndefined();
  expect(result.data).toEqual(JSON.parse(body).data);
});
it('projects extra keys from the same fetch', async () => {
  const { result, raw } = await run(body, true, '{ product { id } }');
  expect(raw).toBe(true);
  expect(result.stringify).toBeUndefined();
  expect(result.data).toEqual({ product: { id: '1' } });
});
it('preserves errors from the same fetch', async () => {
  const { result } = await run(
    '{"data":{"product":null},"errors":[{"message":"broken","path":["product"]}]}',
  );
  expect(result.stringify).toBeUndefined();
  expect(result.errors?.[0]?.message).toBe('broken');
});

it('serializes a replacement data property even when a plugin bypasses the setter', async () => {
  const { result } = await run();
  Object.defineProperty(result, 'data', { value: { product: null }, enumerable: true });
  expect(result.stringify?.(result)).toBe('{"data":{"product":null}}');
});

it('keeps extra result fields when a plugin deletes data', async () => {
  const { result } = await run();
  delete result.data;
  Object.assign(result, { label: 'updated' });
  expect(result.stringify?.(result)).toBe('{"label":"updated"}');
});
