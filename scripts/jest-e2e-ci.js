// CI wrapper for the e2e jest run used with nick-fields/retry.
//
//   node scripts/jest-e2e-ci.js first   first attempt: run every e2e test file
//   node scripts/jest-e2e-ci.js retry   later attempts: rerun only the files that failed
//
// Every run writes jest's JSON results to a file that is deleted before the run starts.
// A retry reads the results of the attempt before it. It reruns only the failed files when
// those results exist and list at least one failed file; in every other case (the previous
// attempt crashed, was killed by the timeout, failed without a failed test file, or the file
// is unreadable) it runs every test file, so a retry can never pass with fewer tests than a
// full run just because failure state is missing or stale.
//
// `jest --onlyFailures` is not used because its state (perf-cache in the jest cache directory,
// which CI restores from earlier runs) is only written when a run finishes, so a crashed
// attempt leaves stale state behind and the retry would run an unrelated subset and pass.
const { spawnSync } = require('child_process');
const { existsSync, mkdirSync, readFileSync, unlinkSync } = require('fs');
const { dirname, resolve } = require('path');

const RESULTS_FILE = resolve(__dirname, '../.cache/jest-e2e-results.json');

function readFailedFiles() {
  if (!existsSync(RESULTS_FILE)) {
    return [];
  }
  try {
    const results = JSON.parse(readFileSync(RESULTS_FILE, 'utf8'));
    if (!Array.isArray(results.testResults)) {
      return [];
    }
    return results.testResults
      .filter(testResult => testResult.status === 'failed')
      .map(testResult => testResult.name);
  } catch {
    return [];
  }
}

function runJest(extraArgs) {
  mkdirSync(dirname(RESULTS_FILE), { recursive: true });
  if (existsSync(RESULTS_FILE)) {
    unlinkSync(RESULTS_FILE);
  }
  const { status, error } = spawnSync(
    'yarn',
    ['test:e2e', '--json', `--outputFile=${RESULTS_FILE}`, ...extraArgs],
    { stdio: 'inherit', cwd: resolve(__dirname, '..') },
  );
  if (error) {
    console.error(error);
    return 1;
  }
  return status ?? 1;
}

const mode = process.argv[2];
if (mode !== 'first' && mode !== 'retry') {
  console.error('Usage: node scripts/jest-e2e-ci.js <first|retry>');
  process.exit(2);
}

let extraArgs = [];
if (mode === 'retry') {
  const failedFiles = readFailedFiles();
  if (failedFiles.length > 0) {
    console.log(
      `Retrying ${failedFiles.length} failed e2e test file(s):\n${failedFiles.join('\n')}`,
    );
    extraArgs = ['--runTestsByPath', ...failedFiles];
  } else {
    console.log('No usable results from the previous attempt, running every e2e test file.');
  }
}

process.exit(runJest(extraArgs));
