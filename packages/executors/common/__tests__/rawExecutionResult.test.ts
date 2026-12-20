import { GraphQLError, parse } from 'graphql';
import { textEncoder as encoder } from '@graphql-mesh/hash-sha256';
import {
  addRawErrorTransform,
  cloneRawExecutionResult,
  createRawExecutionResult,
  getRawResponseBytes,
  isSharedRawResponse,
  requestRawResponse,
  textDecoder,
  wantsRawResponse,
} from '../src/index.js';

function create(json: string) {
  const bytes = encoder.encode(json);
  const parse = jest.fn((bytes: Uint8Array) => {
    const result = JSON.parse(textDecoder.decode(bytes));
    if (result.errors) {
      result.errors = result.errors.map(
        ({ message, ...rest }: { message: string }) => new GraphQLError(message, rest),
      );
    }
    return result;
  });
  return { bytes, parse, result: createRawExecutionResult(bytes, parse) };
}

describe('raw execution results', () => {
  it('is asked for on the request', () => {
    const request = { document: parse('{ a }') };
    expect(wantsRawResponse(request)).toBe(false);
    expect(requestRawResponse(request)).toBe(request);
    expect(wantsRawResponse(request)).toBe(true);
    // a request made from it keeps asking
    expect(wantsRawResponse({ ...request })).toBe(true);
  });

  it('parses only when something reads it, and keeps the bytes until data is read', () => {
    const { bytes, parse, result } = create('{"data":{"a":1}}');
    expect(getRawResponseBytes(result)).toBe(bytes);
    expect(parse).not.toHaveBeenCalled();

    // reading errors doesn't invalidate the bytes for data consumers
    expect(result.errors).toBeUndefined();
    expect(parse).toHaveBeenCalledTimes(1);
    expect(getRawResponseBytes(result)).toBe(bytes);

    expect(result.data).toEqual({ a: 1 });
    expect(parse).toHaveBeenCalledTimes(1);
    expect(getRawResponseBytes(result)).toBeUndefined();
  });

  it('lets go of the bytes when data is set', () => {
    const { result } = create('{"data":{"a":1}}');
    result.data = { a: 2 };
    expect(getRawResponseBytes(result)).toBeUndefined();
    expect(result.data).toEqual({ a: 2 });
  });

  it('does not forward stale bytes after a plugin sets errors or extensions', () => {
    const first = create('{"data":{"a":1}}');
    const second = create('{"data":{"a":1}}');
    first.result.errors = [new GraphQLError('blocked')];
    second.result.extensions = { trace: 'updated' };
    expect(getRawResponseBytes(first.result)).toBeUndefined();
    expect(getRawResponseBytes(second.result)).toBeUndefined();
    expect(cloneRawExecutionResult(first.result)).toBeUndefined();
    expect(first.result.errors?.[0]?.message).toBe('blocked');
    expect(second.result.extensions).toEqual({ trace: 'updated' });
  });

  it('looks like a parsed result', () => {
    const { result } = create('{"data":{"a":1},"extensions":{"b":2}}');
    expect(result).toEqual({ data: { a: 1 }, extensions: { b: 2 } });
    expect(JSON.stringify(result)).toBe('{"data":{"a":1},"extensions":{"b":2}}');
  });

  it('transforms both pending and materialized errors', () => {
    const { parse, result } = create('{"data":null,"errors":[{"message":"boom"}]}');
    expect(addRawErrorTransform(result, e => (e.extensions.first = true))).toBe(true);
    expect(parse).not.toHaveBeenCalled();
    expect(result.errors![0]).toMatchObject({ message: 'boom', extensions: { first: true } });
    expect(addRawErrorTransform(result, e => (e.extensions.second = true))).toBe(true);
    expect(result.errors![0].extensions).toMatchObject({ first: true, second: true });
  });

  it('does not take other results', () => {
    const result = { data: { a: 1 } };
    expect(getRawResponseBytes(result)).toBeUndefined();
    expect(addRawErrorTransform(result, () => {})).toBe(false);
    expect(cloneRawExecutionResult(result)).toBeUndefined();
  });

  it('gives every consumer its own parsed copy of the same bytes', () => {
    const { bytes, result } = create('{"data":{"a":{"b":1}},"errors":[{"message":"boom"}]}');
    addRawErrorTransform(result, e => (e.extensions.seen = true));
    const clone = cloneRawExecutionResult(result)!;
    expect(getRawResponseBytes(clone)).toBe(bytes);
    expect(clone.data).not.toBe(result.data);
    expect(clone.data).toEqual(result.data);
    expect(clone.errors![0].extensions).toMatchObject({ seen: true });
    // both know their original bytes are shared, a lone result doesn't
    expect(isSharedRawResponse(result)).toBe(true);
    expect(isSharedRawResponse(clone)).toBe(true);
    expect(isSharedRawResponse(create('{"data":{}}').result)).toBe(false);
    expect(cloneRawExecutionResult(result)).toBeUndefined();
  });

  it('preserves transforms when cloning a result whose errors were read', () => {
    const { result } = create('{"data":null,"errors":[{"message":"boom"}]}');
    addRawErrorTransform(result, e => (e.extensions.first = true));
    expect(result.errors![0].extensions.first).toBe(true);
    addRawErrorTransform(result, e => (e.extensions.second = true));
    expect(cloneRawExecutionResult(result)?.errors?.[0].extensions).toMatchObject({
      first: true,
      second: true,
    });
  });
});
