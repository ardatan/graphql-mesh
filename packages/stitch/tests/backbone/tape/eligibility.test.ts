import { getOperationAST } from 'graphql';
import { getFragmentsFromDocument } from '@graphql-tools/executor';
import { buildStitchPlan, getBackboneExecutorBySchema } from '../../../src/backbone/index';
import { planNarrowTapeMode } from '../../../src/backbone/tape/eligibility';
import { setNarrowTapeEnabled } from '../../../src/backbone/tape/execute';
import { resetTapeExperimentFlags } from '../../../src/backbone/tape/flags';
import { K_OBJ, quotedKey, ResponseTape } from '../../../src/backbone/tape/responseTape';
import { makeProductsOnlySchema } from './fixtures';

describe('narrow response tape', () => {
  beforeEach(() => {
    setNarrowTapeEnabled(true);
  });
  afterEach(() => {
    resetTapeExperimentFlags();
  });

  it('tokenizes a small object and reads members', () => {
    const tape = new ResponseTape();
    const top = tape.add(new TextEncoder().encode('{"data":{"x":1,"y":"z"}}'));
    expect(top).toBeGreaterThanOrEqual(0);
    expect(tape.kind(top)).toBe(K_OBJ);
    const data = tape.member(top, quotedKey('data'));
    expect(data).toBeGreaterThanOrEqual(0);
    expect(tape.read(data)).toEqual({ x: 1, y: 'z' });
  });

  it('classifies a root-only single-hop plan as root-single-hop', async () => {
    const { schema, document } = await makeProductsOnlySchema();
    const operation = getOperationAST(document, undefined)!;
    const plan = buildStitchPlan(schema, operation, getFragmentsFromDocument(document));
    expect(plan.incomplete).toBe(false);
    expect(planNarrowTapeMode(plan)).toBe('root-single-hop');
  });

  it('executes a root-only query via the tape path with correct data', async () => {
    const { schema, document, expected } = await makeProductsOnlySchema();
    const executor = getBackboneExecutorBySchema(schema);
    const result = (await executor({ document, context: {} })) as {
      data?: unknown;
      stringify?: () => Uint8Array | string;
    };
    expect(result).toEqual(expected);
    // Written-result marker: tape path attaches stringify over response bytes.
    expect(typeof result.stringify).toBe('function');
    const bytes = result.stringify!();
    expect(bytes instanceof Uint8Array || typeof bytes === 'string').toBe(true);
  });
});
