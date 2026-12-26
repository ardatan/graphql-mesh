#!/usr/bin/env node
/**
 * Run `changeset publish` and recover npm E409 staged-version conflicts.
 *
 * npm returns `Cannot publish over previously staged version` when another
 * publish already uploaded a version that is not readable yet. Changesets stops
 * there and leaves later packages untried. Wait for the rejected versions to
 * become readable and accept them only if they were published from this commit
 * without `workspace:` ranges. Then publish the untried packages and create any
 * missing git tags. Any other publish error fails the job.
 *
 * A version of this release that is readable before publishing gets the same
 * check and a tag, for example after an earlier attempt failed halfway.
 *
 * The reusable workflow then runs `git push origin --tags`, which fails when a
 * local tag differs from the remote one, so reconcile tags first.
 */
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { unionPackages } from './release/publish-log.mjs';
import { recoverStagedPublish } from './release/recover.mjs';
import { findUploadedPackages } from './release/registry.mjs';
import { ensureGitTags, headCommit, reconcileRemoteTags } from './release/tags.mjs';
import { changedPublicPackages } from './release/workspace.mjs';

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
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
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

function publish() {
  return runCaptured(process.execPath, [changesetBin, 'publish', ...process.argv.slice(2)]);
}

async function main() {
  const cwd = process.cwd();
  const changed = changedPublicPackages(cwd);
  // Check these before publishing, so that no package is published on top of a
  // version from another commit.
  const uploaded = await findUploadedPackages(changed, headCommit(cwd));
  const result = await recoverStagedPublish({ ...(await publish()), cwd, publish });
  if (result.exitCode !== 0) {
    process.exitCode = result.exitCode;
    return;
  }
  if (result.recovered) {
    console.log(
      `Recovered ${result.packages.length} package(s) after npm E409 staged-version conflicts.`,
    );
  }
  // Changesets does not tag versions it skips.
  ensureGitTags(uploaded, cwd);
  reconcileRemoteTags(cwd, { packages: unionPackages(changed, result.packages) });
}

main().catch(err => {
  console.error(err);
  process.exitCode = 1;
});
