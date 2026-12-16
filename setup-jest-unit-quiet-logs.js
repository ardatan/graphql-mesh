// Unit-only: Yoga logs every HTTP hit at info ("Request processed").
// `createLoggerFromLogging` hardcodes level `info` when `logging` is omitted/true
// (ignores LOG_LEVEL), which floods unit console.info. Do not load this for
// e2e/integration — those suites assert on info logs ("Done!", AUTHORS_TEST_*, …)
// and spawn children that inherit process.env.
const path = require('path');

if (process.env.LOG_LEVEL == null) {
  process.env.LOG_LEVEL = 'warn';
}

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
