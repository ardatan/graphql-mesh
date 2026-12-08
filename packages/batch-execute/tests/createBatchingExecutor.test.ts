import { parse } from 'graphql';
import type { ExecutionRequest, ExecutionResult, Executor } from '@graphql-tools/utils';
import { createBatchingExecutor } from '../src/index.js';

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
