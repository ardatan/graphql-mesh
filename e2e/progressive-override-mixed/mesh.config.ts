import { defineConfig } from '@graphql-hive/gateway';

/**
 * Named labels via OVERRIDE_LABELS. Percent(x) via PROGRESSIVE_OVERRIDE_RNG
 * (Hive e2e seed) else Math.random — same semantics as UnifiedGraphManager's
 * defaultPercentOverrideHandler (gateway owns activeLabels; no stitch RNG).
 */
export const gatewayConfig = defineConfig({
  progressiveOverride: label => {
    if (process.env['OVERRIDE_LABELS']?.includes(label)) {
      return true;
    }
    const match = /^percent\((\d+(?:\.\d+)?)\)$/.exec(label);
    const percentageStr = match?.[1];
    if (!percentageStr) {
      return false;
    }
    const parsed = parseFloat(percentageStr);
    if (Number.isNaN(parsed) || parsed < 0 || parsed > 100) {
      return false;
    }
    const rngEnv = process.env['PROGRESSIVE_OVERRIDE_RNG'];
    let rng = Math.random();
    if (rngEnv != null && rngEnv !== '') {
      const seeded = parseFloat(rngEnv);
      if (!Number.isNaN(seeded) && seeded >= 0 && seeded < 1) {
        rng = seeded;
      }
    }
    return rng < parsed / 100;
  },
});
