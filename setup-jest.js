require('json-bigint-patch');
// Needed only for Jest
const { patchSymbols } = require('@whatwg-node/disposablestack');
patchSymbols();

// Yoga / gateway-runtime still read `fetchAPI.crypto` for request ids.
// @whatwg-node/fetch >=0.12 no longer exports it — use the platform crypto.
const whatwgFetch = require('@whatwg-node/fetch');
if (whatwgFetch && whatwgFetch.crypto == null) {
  Object.defineProperty(whatwgFetch, 'crypto', {
    value: globalThis.crypto,
    configurable: true,
    enumerable: true,
  });
}

// Opt-in test-level retries (set JEST_RETRY_TIMES in CI for unit and integration runs only).
// jest-circus re-runs just the failed test; beforeAll state is not recreated on retry,
// so e2e and leak runs must not set this variable.
const retryTimes = Number.parseInt(process.env.JEST_RETRY_TIMES || '', 10);
if (Number.isInteger(retryTimes) && retryTimes > 0) {
  jest.retryTimes(retryTimes, { logErrorsBeforeRetry: true });
}
