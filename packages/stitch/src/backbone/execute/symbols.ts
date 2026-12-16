/**
 * Root response keys written by local Island leaf resolvers. Schema completion
 * keeps their gateway-internal values (skip parseValue); direct executor
 * projection serializes once for the client.
 */
export const LOCAL_ROOT_LEAF_KEYS = Symbol.for('graphql-tools.stitch.localRootLeafKeys');
