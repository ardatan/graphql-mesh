/** Explicit wire/input values for raw subgraph nodes (GQL17 sources[].value). */
export const WIRE_VARIABLE_VALUES = Symbol.for('graphql-tools.stitch.wireVariableValues');

/**
 * Coerced variable bag built once in {@link executeQueryPlan}, handed to the
 * executor for projection so `parseValue` is not run a second time.
 * Non-enumerable on the result; cleared after projection reads it.
 */
export const COERCED_VARIABLE_VALUES = Symbol.for('graphql-tools.stitch.coercedVariableValues');

/**
 * Root response keys written by local Island leaf resolvers. Schema completion
 * keeps their gateway-internal values (skip parseValue); direct executor
 * projection serializes once for the client.
 */
export const LOCAL_ROOT_LEAF_KEYS = Symbol.for('graphql-tools.stitch.localRootLeafKeys');

/**
 * Set on a wire {@link ExecutionResult} when finalize already ran the client
 * projection (node/projection fusion). Executor skips a second project walk.
 */
export const WIRE_ALREADY_PROJECTED = Symbol.for('graphql-tools.stitch.wireAlreadyProjected');
