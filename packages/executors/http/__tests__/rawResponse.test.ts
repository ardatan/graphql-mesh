import { GraphQLError, parse } from 'graphql';
import { textEncoder } from '@graphql-mesh/hash-sha256';
import {
  getRawResponseBytes,
  isSharedRawResponse,
  requestRawResponse,
} from '@graphql-tools/executor-common';
import { isAsyncIterable, type ExecutionResult } from '@graphql-tools/utils';
import { fakePromise } from '@whatwg-node/promise-helpers';
import { buildHTTPExecutor } from '../src/index.js';

const body = '{"data":{"node":{"value":"v"}}}';
const document = parse('{ node { value } }');

function assertSingleResult(
  result: ExecutionResult | AsyncIterable<ExecutionResult>,
): asserts result is ExecutionResult {
  if (isAsyncIterable(result)) {
    throw new Error('Expected a single execution result');
  }
}

describe('raw responses', () => {
  it('gives the body as bytes when asked for, parsed only when read', async () => {
    const parseJson = jest.spyOn(JSON, 'parse');
    await using executor = buildHTTPExecutor({
      fetch: async () => new Response(body, { headers: { 'content-type': 'application/json' } }),
    });
    const result = await executor(requestRawResponse({ document }));
    assertSingleResult(result);
    expect(new TextDecoder().decode(getRawResponseBytes(result))).toBe(body);
    // a byte consumer can take the body without triggering JSON parsing
    expect(parseJson.mock.calls.filter(([text]) => text === body)).toHaveLength(0);
    expect(result.errors).toBeUndefined();
    expect(result.data).toEqual({ node: { value: 'v' } });
    expect(parseJson.mock.calls.filter(([text]) => text === body)).toHaveLength(1);
  });

  it.each([
    { raw: false, status: 200, exposeHTTPDetailsInExtensions: false },
    { raw: true, status: 500, exposeHTTPDetailsInExtensions: false },
    { raw: true, status: 200, exposeHTTPDetailsInExtensions: true },
  ])('returns a parsed result for %j', async ({ raw, status, exposeHTTPDetailsInExtensions }) => {
    await using executor = buildHTTPExecutor({
      exposeHTTPDetailsInExtensions,
      fetch: async () => Response.json({ data: null, errors: [{ message: 'boom' }] }, { status }),
    });
    const request = { document };
    const result = await executor(raw ? requestRawResponse(request) : request);
    assertSingleResult(result);
    expect(getRawResponseBytes(result)).toBeUndefined();
    expect(result.errors?.[0]).toBeInstanceOf(GraphQLError);
    expect(result.errors?.[0].message).toBe('boom');
    if (exposeHTTPDetailsInExtensions) {
      expect(result.extensions).toMatchObject({ response: { status } });
    }
  });

  it('keeps a sync fetch sync, with a parsed result', () => {
    const executor = buildHTTPExecutor({
      fetch: () =>
        ({
          ok: true,
          status: 200,
          statusText: 'OK',
          headers: new Headers({ 'content-type': 'application/json' }),
          arrayBuffer: () => fakePromise(textEncoder.encode(body).buffer),
          json: () => JSON.parse(body),
          text: () => body,
        }) as any,
    });
    const result = executor(requestRawResponse({ document }));
    assertSingleResult(result);
    expect(getRawResponseBytes(result)).toBeUndefined();
    expect(result.data).toEqual({ node: { value: 'v' } });
  });

  it('validates the response when materializing it', async () => {
    await using executor = buildHTTPExecutor({
      fetch: async () =>
        new Response('{', { headers: { 'content-type': 'application/graphql-response+json' } }),
    });
    const result = await executor(requestRawResponse({ document }));
    assertSingleResult(result);
    expect(new TextDecoder().decode(getRawResponseBytes(result))).toBe('{');
    expect(result.errors?.[0]).toMatchObject({
      message: 'Unexpected response: "{"',
      extensions: { code: 'RESPONSE_VALIDATION_FAILED', response: { body: '{' } },
    });
  });

  it('gives every consumer of a shared inflight request the bytes and its own data', async () => {
    let finish!: (response: Response) => void;
    const response = new Promise<Response>(resolve => {
      finish = resolve;
    });
    const fetch = jest.fn(() => response);
    await using executor = buildHTTPExecutor({ fetch });
    const pending = [1, 2, 3].map(() => executor(requestRawResponse({ document })));
    finish(new Response(body, { headers: { 'content-type': 'application/json' } }));
    const results = await Promise.all(pending);
    expect(fetch).toHaveBeenCalledTimes(1);
    const bytes = results.map(result => {
      assertSingleResult(result);
      expect(isSharedRawResponse(result)).toBe(true);
      return getRawResponseBytes(result);
    });
    expect(bytes[0]).toBeDefined();
    expect(new Set(bytes).size).toBe(1);
    const datas = results.map(result => {
      assertSingleResult(result);
      return result.data;
    });
    expect(new Set(datas).size).toBe(3);
    datas[0].node.value = 'changed';
    expect(datas[1]).toEqual({ node: { value: 'v' } });
  });

  it.each([false, true])(
    'only returns bytes to requests that opt in (raw first: %s)',
    async rawFirst => {
      const fetch = jest.fn(
        async () => new Response(body, { headers: { 'content-type': 'application/json' } }),
      );
      await using executor = buildHTTPExecutor({ fetch });
      const [first, second] = await Promise.all([
        executor(rawFirst ? requestRawResponse({ document }) : { document }),
        executor(rawFirst ? { document } : requestRawResponse({ document })),
      ]);
      const [raw, parsed] = rawFirst ? [first, second] : [second, first];
      assertSingleResult(raw);
      assertSingleResult(parsed);
      expect(getRawResponseBytes(raw)).toBeDefined();
      expect(getRawResponseBytes(parsed)).toBeUndefined();
      expect(parsed.data).toEqual({ node: { value: 'v' } });
    },
  );
});
