/**
 * Mesh-quality overrides for Hive federation-gateway-audit expectations.
 * Prefer real backbone fixes; only add entries when Mesh intentionally diverges
 * from the audit expectation and the Mesh test should follow Mesh.
 */
export const MESH_COMPAT_OVERRIDES: Record<
  string,
  Record<number, { data?: unknown; errors?: boolean }>
> = {
  // partial-union-complex q0/q1 previously overrode exclusive-field nulls.
  // Mesh now omits those selections on multi-candidate shareable paths in
  // buildStitchPlan, so raw audit expectations apply.
};
