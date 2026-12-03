/**
 * Mesh-quality overrides for Hive federation-gateway-audit expectations.
 * Prefer real backbone fixes; only add entries when Mesh is intentionally better
 * than Router and the audit expectation should follow Mesh.
 */
export const MESH_COMPAT_OVERRIDES: Record<
  string,
  Record<number, { data?: unknown; errors?: boolean }>
> = {
  // Shareable-path union members stay typed from the owning subgraph; Mesh keeps
  // exclusive fields (Router intersection-nulls them). Typename preservation is
  // the real fix in mergeShareableArrays — these overrides only accept the
  // better non-null exclusive values.
  'partial-union-complex': {
    0: {
      data: {
        rootA: {
          wrapper: {
            actions: [
              { __typename: 'Common', label: 'common label' },
              { __typename: 'OnlyA', a: 'only a' },
            ],
          },
        },
      },
    },
    1: {
      data: {
        rootB: {
          wrapper: {
            actions: [
              { __typename: 'Common', label: 'common label' },
              { __typename: 'OnlyB', b: 'only b' },
            ],
          },
        },
      },
    },
  },
};
