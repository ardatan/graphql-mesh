export { planNarrowTapeMode, type NarrowTapeMode } from './eligibility.js';
export {
  tryExecuteNarrowTape,
  setEntityTapeEnabled,
  setNarrowTapeEnabled,
  setNarrowTapeDisabled,
  ENTITY_TAPE_ENABLED,
  NARROW_TAPE_ENABLED,
} from './execute.js';
export {
  RAW_HOP_OPT_IN,
  WRITTEN_RESULT_ENABLED,
  setRawHopOptIn,
  setWrittenResultEnabled,
  resetTapeExperimentFlags,
} from './flags.js';
export { ResponseTape, ResponseWriter, quotedKey, K_OBJ, K_ARR } from './responseTape.js';
export { maybeAttachWrittenStringify } from './writtenFromObject.js';
