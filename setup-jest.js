require('json-bigint-patch');
// Needed only for Jest
const { patchSymbols } = require('@whatwg-node/disposablestack');
patchSymbols();

// Yoga logs every HTTP hit at info ("Request processed"). `createLoggerFromLogging`
// hardcodes level `info` when `logging` is omitted/true (ignores LOG_LEVEL), so
// unit suites flood console.info. Default the harness to warn and remap that
// yoga/gateway default; suites can still pass `logging: 'info'` / set LOG_LEVEL.
const path = require('path');
if (process.env.LOG_LEVEL == null) {
  process.env.LOG_LEVEL = 'warn';
}
{
  const yogaRoot = path.dirname(require.resolve('graphql-yoga/package.json'));
  // Bypass package "exports"; Jest uses the CJS build for graphql-yoga.
  const yogaLogger = require(path.join(yogaRoot, 'cjs/logger.js'));
  const origCreateLoggerFromLogging = yogaLogger.createLoggerFromLogging;
  yogaLogger.createLoggerFromLogging = function createLoggerFromLogging(logging) {
    if (logging == null || logging === true) {
      const level = process.env.LOG_LEVEL;
      if (level === 'false' || level === 'silent') {
        return origCreateLoggerFromLogging(false);
      }
      return origCreateLoggerFromLogging(level || 'warn');
    }
    return origCreateLoggerFromLogging(logging);
  };
}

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
