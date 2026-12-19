import { FormData as WhatwgFormData } from '@whatwg-node/fetch';
import { raceAbort } from '../src/abort.js';
import { bufferFetchBody } from '../src/buffer.js';
import { mergeCookieHeader, setHeaderCaseInsensitive } from '../src/headers.js';

describe('SAP OData CSRF body buffering', () => {
  it('replaces CSRF headers case-insensitively (no duplicate keys)', () => {
    const next = setHeaderCaseInsensitive(
      { 'X-CSRF-Token': 'stale', Accept: 'application/json' },
      'x-csrf-token',
      'fresh',
    );
    expect(next).toEqual({ Accept: 'application/json', 'x-csrf-token': 'fresh' });
    expect(new Headers(next).get('x-csrf-token')).toBe('fresh');
  });

  it('preserves generated Content-Type when buffering FormData', async () => {
    const form = new FormData();
    form.append('a', '1');
    const buffered = await bufferFetchBody({ method: 'POST', body: form, headers: {} });
    const headers = new Headers(buffered.headers);
    expect(headers.get('content-type')).toMatch(/^multipart\/form-data;/i);
    expect(buffered.body).toBeInstanceOf(ArrayBuffer);
  });

  it('serializes ponyfill FormData as multipart (not text/plain)', async () => {
    const form = new WhatwgFormData();
    form.append('a', '1');
    // Global FormData !== @whatwg-node/fetch FormData in this runtime.
    expect(form instanceof FormData).toBe(false);
    const buffered = await bufferFetchBody({ method: 'POST', body: form, headers: {} });
    const headers = new Headers(buffered.headers);
    expect(headers.get('content-type')).toMatch(/^multipart\/form-data;/i);
    expect(buffered.body).toBeInstanceOf(ArrayBuffer);
    expect((buffered.body as unknown as ArrayBuffer).byteLength).toBeGreaterThan(20);
  });

  it('buffers a native Blob body and preserves its type', async () => {
    const blob = new Blob(['hello'], { type: 'text/plain' });
    const buffered = await bufferFetchBody({ method: 'POST', body: blob, headers: {} });
    const headers = new Headers(buffered.headers);
    expect(headers.get('content-type')).toBe('text/plain');
    expect(buffered.body).toBeInstanceOf(ArrayBuffer);
    expect(Buffer.from(buffered.body as unknown as ArrayBuffer).toString()).toBe('hello');
  });

  it('encodes URLSearchParams string chunks before concatenation', async () => {
    const params = new URLSearchParams({ a: '1', b: 'x y' });
    const buffered = await bufferFetchBody({ method: 'POST', body: params, headers: {} });
    const headers = new Headers(buffered.headers);
    expect(headers.get('content-type')).toMatch(/^application\/x-www-form-urlencoded/i);
    expect(buffered.body).toBeInstanceOf(ArrayBuffer);
    expect(Buffer.from(buffered.body as unknown as ArrayBuffer).toString()).toBe('a=1&b=x+y');
  });

  it('rejects buffering when the signal is already aborted', async () => {
    let canceled = false;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('chunk'));
      },
      cancel() {
        canceled = true;
      },
    });
    const signal = AbortSignal.abort();
    await expect(bufferFetchBody({ method: 'POST', body: stream }, signal)).rejects.toMatchObject({
      name: 'AbortError',
    });
    await Promise.resolve();
    expect(canceled).toBe(true);
  });

  it('raceAbort observes shared rejection when the signal is already aborted', async () => {
    let unhandled = 0;
    const onUnhandled = () => {
      unhandled += 1;
    };
    process.on('unhandledRejection', onUnhandled);
    try {
      let rejectShared!: (err: Error) => void;
      const shared = new Promise<string>((_resolve, reject) => {
        rejectShared = reject;
      });
      const signal = AbortSignal.abort();
      await expect(raceAbort(shared, signal)).rejects.toMatchObject({ name: 'AbortError' });
      rejectShared(new Error('token fetch failed'));
      await Promise.resolve();
      await Promise.resolve();
      expect(unhandled).toBe(0);
    } finally {
      process.off('unhandledRejection', onUnhandled);
    }
  });

  it('cancels the underlying stream when abort fires during buffering', async () => {
    let canceled = false;
    const stream = new ReadableStream({
      start() {
        // Never enqueue/close: stay pending until cancel.
      },
      cancel() {
        canceled = true;
      },
    });
    const ac = new AbortController();
    const pending = bufferFetchBody({ method: 'POST', body: stream }, ac.signal);
    await new Promise(resolve => setTimeout(resolve, 10));
    ac.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(canceled).toBe(true);
  });

  it('rejects abort without waiting for pending adapted-stream cleanup', async () => {
    let canceled = false;
    const stream = new ReadableStream({
      start() {
        // Never enqueue/close: stay pending until cancel.
      },
      cancel() {
        canceled = true;
        return new Promise(() => {
          // Pending cleanup must not block abort rejection.
        });
      },
    });
    const ac = new AbortController();
    const pending = bufferFetchBody({ method: 'POST', body: stream }, ac.signal);
    await new Promise(resolve => setTimeout(resolve, 10));
    ac.abort();
    await expect(
      Promise.race([
        pending,
        new Promise((_, reject) => setTimeout(() => reject(new Error('abort hung')), 100)),
      ]),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(canceled).toBe(true);
  });
  it('raceAbort rejects the waiter without cancelling shared work', async () => {
    let settled = false;
    const shared = new Promise<string>(resolve => {
      setTimeout(() => {
        settled = true;
        resolve('done');
      }, 40);
    });
    const ac = new AbortController();
    const waiter = raceAbort(shared, ac.signal);
    ac.abort();
    await expect(waiter).rejects.toMatchObject({ name: 'AbortError' });
    await expect(shared).resolves.toBe('done');
    expect(settled).toBe(true);
  });
});
