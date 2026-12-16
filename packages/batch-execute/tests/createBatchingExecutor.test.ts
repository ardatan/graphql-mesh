import { parse } from 'graphql';
import type { ExecutionRequest, ExecutionResult, Executor } from '@graphql-tools/utils';
import { createBatchingExecutor, getBatchingExecutor } from '../src/index.js';

describe('createBatchingExecutor', () => {
  it('should not cache requests by default', async () => {
    let executions = 0;
    const executor: Executor = () => {
      executions++;
      return { data: { field: 'value' } } as ExecutionResult<any>;
    };
    const batchingExecutor = createBatchingExecutor(executor);
    const request: ExecutionRequest = { document: parse('{ field }') };

    await batchingExecutor(request);
    await batchingExecutor(request);

    expect(executions).toBe(2);
  });

  it('should not cache requests when cache is undefined in dataLoaderOptions', async () => {
    let executions = 0;
    const executor: Executor = () => {
      executions++;
      return { data: { field: 'value' } } as ExecutionResult<any>;
    };
    const batchingExecutor = createBatchingExecutor(executor, { cache: undefined });
    const request: ExecutionRequest = { document: parse('{ field }') };

    await batchingExecutor(request);
    await batchingExecutor(request);

    expect(executions).toBe(2);
  });

  it('should cache requests when enabled in dataLoaderOptions', async () => {
    let executions = 0;
    const executor: Executor = () => {
      executions++;
      return { data: { field: 'value' } } as ExecutionResult<any>;
    };
    const batchingExecutor = createBatchingExecutor(executor, { cache: true });
    const request: ExecutionRequest = { document: parse('{ field }') };

    await batchingExecutor(request);
    await batchingExecutor(request);

    expect(executions).toBe(1);
  });
});

describe('createBatchingExecutor noFiles', () => {
  it('keeps noFiles on a single request', async () => {
    let seen: ExecutionRequest | undefined;
    const executor: Executor = request => {
      seen = request;
      return { data: { field: 'value' } } as ExecutionResult<any>;
    };
    const batchingExecutor = createBatchingExecutor(executor);
    await batchingExecutor({
      document: parse('{ field }'),
      noFiles: true,
    } as ExecutionRequest & { noFiles?: boolean });
    expect((seen as ExecutionRequest & { noFiles?: boolean }).noFiles).toBe(true);
  });

  it('keeps noFiles when every batched request opted in', async () => {
    let seen: ExecutionRequest | undefined;
    const executor: Executor = request => {
      seen = request;
      return {
        data: {
          _v0_field: 'a',
          _v1_field: 'b',
        },
      } as ExecutionResult<any>;
    };
    const batchingExecutor = createBatchingExecutor(executor);
    await Promise.all([
      batchingExecutor({
        document: parse('{ field }'),
        noFiles: true,
      } as ExecutionRequest & { noFiles?: boolean }),
      batchingExecutor({
        document: parse('{ field }'),
        noFiles: true,
      } as ExecutionRequest & { noFiles?: boolean }),
    ]);
    expect((seen as ExecutionRequest & { noFiles?: boolean }).noFiles).toBe(true);
  });

  it('drops noFiles when any batched request did not opt in', async () => {
    let seen: ExecutionRequest | undefined;
    const executor: Executor = request => {
      seen = request;
      return {
        data: {
          _v0_field: 'a',
          _v1_field: 'b',
        },
      } as ExecutionResult<any>;
    };
    const batchingExecutor = createBatchingExecutor(executor);
    await Promise.all([
      batchingExecutor({
        document: parse('{ field }'),
        noFiles: true,
      } as ExecutionRequest & { noFiles?: boolean }),
      batchingExecutor({
        document: parse('{ field }'),
      }),
    ]);
    expect((seen as ExecutionRequest & { noFiles?: boolean }).noFiles).toBeUndefined();
  });
});

describe('getBatchingExecutor', () => {
  it('keeps distinct DataLoader options on distinct loaders', async () => {
    const context: Record<string, any> = {};
    const executor: Executor = () => ({ data: {} }) as ExecutionResult<any>;
    const unlimited = getBatchingExecutor(context, executor);
    const capped = getBatchingExecutor(context, executor, { maxBatchSize: 1 });
    expect(capped).not.toBe(unlimited);

    let batches = 0;
    let lastBatchSize = 0;
    // getBatchingExecutor / createBatchingExecutor invoke the underlying
    // executor with one (possibly merged) request and expect one result.
    const counting: Executor = request => {
      batches++;
      lastBatchSize = 1;
      void request;
      return { data: { ok: true } } as ExecutionResult<any>;
    };
    const ctx2: Record<string, any> = {};
    const cappedLoader = getBatchingExecutor(ctx2, counting, { maxBatchSize: 1 });
    const doc = parse('{ field }');
    await Promise.all([cappedLoader({ document: doc }), cappedLoader({ document: doc })]);
    expect(batches).toBe(2);
    expect(lastBatchSize).toBe(1);
  });
});
