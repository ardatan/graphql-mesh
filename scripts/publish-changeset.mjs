#!/usr/bin/env node
/**
 * Run `changeset publish` and recover npm E409 staged-version conflicts.
 *
 * A first PUT can be accepted and held for review. A retry of the same
 * version then returns `Cannot publish over previously staged version`.
 * When those versions become readable on the registry, treat them as
 * published, create any missing git tags, and exit 0 so the release job
 * can continue. Do not republish versions that are already on npm.
 *
 * After publish, drop local tags that already exist on the remote at the
 * same commit. The reusable workflow then runs `git push origin --tags`,
 * which otherwise fails when a remote annotated tag already exists.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { recoverStagedPublish } from './release/recover.mjs';
import { reconcileRemoteTags } from './release/tags.mjs';

const require = createRequire(import.meta.url);
const changesetBin = require.resolve('@changesets/cli/bin.js');

/**
 * @param {string} command
 * @param {string[]} args
 * @returns {Promise<{ exitCode: number, output: string }>}
 */
function runCaptured(command, args) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, {
      stdio: ['inherit', 'pipe', 'pipe'],
      env: process.env,
    });
    let output = '';
    child.stdout.on('data', chunk => {
      output += chunk;
      process.stdout.write(chunk);
    });
    child.stderr.on('data', chunk => {
      output += chunk;
      process.stderr.write(chunk);
    });
    child.on('error', reject);
    child.on('close', exitCode => {
      resolve({ exitCode: exitCode ?? 1, output });
    });
  });
}

async function main() {
  const { exitCode, output } = await runCaptured(process.execPath, [
    changesetBin,
    'publish',
    ...process.argv.slice(2),
  ]);
  if (exitCode !== 0) {
    const recovery = await recoverStagedPublish({
      output,
      exitCode,
      cwd: process.cwd(),
    });
    if (!recovery.recovered) {
      process.exitCode = exitCode;
      return;
    }
    console.log(
      `Recovered ${recovery.packages.length} package(s) after npm E409 staged-version conflicts.`,
    );
  }
  reconcileRemoteTags(process.cwd());
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
