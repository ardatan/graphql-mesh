import { performance } from 'node:perf_hooks';
import { getBackboneExecutorBySchema } from '../../../src/backbone/index';
import { setNarrowTapeEnabled } from '../../../src/backbone/tape/execute';
import { resetTapeExperimentFlags } from '../../../src/backbone/tape/flags';
import { makeProductsOnlySchema } from './fixtures';

/**
 * Local microbench (not CI-gated). Compares tape root path vs forced object path
 * on the same single-hop fixture. Prints JSON lines for the experiment report.
 */
describe('narrow tape root microbench', () => {
  afterEach(() => {
    resetTapeExperimentFlags();
  });

  it('measures tape vs object on root-single-hop', async () => {
    const { schema, document } = await makeProductsOnlySchema();
    const executor = getBackboneExecutorBySchema(schema);
    const WARM = 200;
    const ITER = 3000;

    const run = async (label: string) => {
      for (let i = 0; i < WARM; i++) {
        await executor({ document, context: {} });
      }
      const t0 = performance.now();
      for (let i = 0; i < ITER; i++) {
        const r = (await executor({ document, context: {} })) as {
          data?: { topProducts?: unknown[] };
        };
        if (r?.data?.topProducts?.length !== 2) {
          throw new Error(`bad result for ${label}`);
        }
      }
      const ms = performance.now() - t0;
      const hz = (ITER / ms) * 1000;
      const usPerOp = (ms / ITER) * 1000;
      // eslint-disable-next-line no-console
      console.log(
        JSON.stringify({
          label,
          iters: ITER,
          ms: +ms.toFixed(2),
          hz: +hz.toFixed(2),
          usPerOp: +usPerOp.toFixed(2),
        }),
      );
      return { hz, usPerOp };
    };

    setNarrowTapeEnabled(true);
    const tape = await run('tape-root');
    setNarrowTapeEnabled(false);
    const object = await run('object-fallback');
    const ratio = tape.hz / object.hz;
    // eslint-disable-next-line no-console
    console.log(
      JSON.stringify({
        tapeOverObject: +ratio.toFixed(3),
        tapeUs: +tape.usPerOp.toFixed(2),
        objectUs: +object.usPerOp.toFixed(2),
        win: ratio > 1.05,
      }),
    );
    expect(tape.hz).toBeGreaterThan(0);
    expect(object.hz).toBeGreaterThan(0);
  });
});
