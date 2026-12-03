export {
  composeSubgraphsForHive,
  extractPublicSdl,
  type CompositionError,
  type CompositionFailure,
  type CompositionResponse,
  type CompositionSuccess,
  type HiveSubgraphInput,
} from './compose.js';
export {
  createExternalCompositionHandler,
  DEFAULT_HOST,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_PORT,
  DEFAULT_REQUEST_TIMEOUT_MS,
  resolveConfigFromEnv,
  type ExternalCompositionHandler,
  type ExternalCompositionHandlerOptions,
  type ExternalCompositionLogger,
  type ExternalCompositionServerOptions,
  type ResolvedEnvConfig,
} from './server.js';
export {
  SIGNATURE_HEADER_NAME,
  signHivePayload,
  verifyHiveSignature,
  type SignatureVerificationError,
} from './signature.js';
