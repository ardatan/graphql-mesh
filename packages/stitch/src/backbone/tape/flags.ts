/**
 * Experiment knobs for Ideas A/B/C/E from the Gateway #2821 Mesh review.
 * Default off so production execute is unchanged unless explicitly enabled.
 */

/** Idea E: narrow response tape (root + entity link-merge). */
export let NARROW_TAPE_ENABLED = process.env.MESH_NARROW_TAPE === '1';

/**
 * Idea E entity mode. When narrow tape is on, entity link-merge is on by
 * default (federation cell). Set MESH_ENTITY_TAPE=0 to force root-only.
 */
export let ENTITY_TAPE_ENABLED =
  process.env.MESH_ENTITY_TAPE === '0' ? false : process.env.MESH_NARROW_TAPE === '1';

/** Idea B: requestRawResponse on eligible hops; still merge/project as objects. */
export let RAW_HOP_OPT_IN = process.env.MESH_RAW_HOP === '1';

/**
 * Idea C: after object finalize/project, attach a written `stringify` over
 * JSON bytes so Yoga/gateway can skip a second encode.
 */
export let WRITTEN_RESULT_ENABLED = process.env.MESH_WRITTEN_RESULT === '1';

export function setNarrowTapeEnabled(enabled: boolean) {
  NARROW_TAPE_ENABLED = enabled;
  if (enabled && process.env.MESH_ENTITY_TAPE !== '0') {
    ENTITY_TAPE_ENABLED = true;
  }
  if (!enabled) {
    ENTITY_TAPE_ENABLED = false;
  }
}

export function setEntityTapeEnabled(enabled: boolean) {
  ENTITY_TAPE_ENABLED = enabled;
}

export function setRawHopOptIn(enabled: boolean) {
  RAW_HOP_OPT_IN = enabled;
}

export function setWrittenResultEnabled(enabled: boolean) {
  WRITTEN_RESULT_ENABLED = enabled;
}

/** @deprecated use setNarrowTapeEnabled(false) */
export function setNarrowTapeDisabled(disabled: boolean) {
  setNarrowTapeEnabled(!disabled);
}

/** Reset all experiment flags (tests). */
export function resetTapeExperimentFlags() {
  NARROW_TAPE_ENABLED = process.env.MESH_NARROW_TAPE === '1';
  ENTITY_TAPE_ENABLED =
    process.env.MESH_ENTITY_TAPE === '0' ? false : process.env.MESH_NARROW_TAPE === '1';
  RAW_HOP_OPT_IN = process.env.MESH_RAW_HOP === '1';
  WRITTEN_RESULT_ENABLED = process.env.MESH_WRITTEN_RESULT === '1';
}
