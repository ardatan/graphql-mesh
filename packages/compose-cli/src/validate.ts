export { validateSupergraphSdl } from '@graphql-mesh/fusion-composition';

export class FatalCompositionError extends Error {
  constructor(message: string) {
    super(`Fatal composition error: ${message}`);
    this.name = 'FatalCompositionError';
    Error.captureStackTrace(this, this.constructor);
  }
}
