import { execFile } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { chmod, mkdir, mkdtemp, rename, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fetch } from '@whatwg-node/fetch';

const execFileAsync = promisify(execFile);

export const APOLLO_ROUTER_VERSION = '2.19.0';

const LOCK_POLL_MS = 200;
const LOCK_WAIT_TIMEOUT_MS = 120_000;
const LOCK_STALE_MS = 120_000;

async function isRouterReady(binPath: string): Promise<boolean> {
  try {
    await execFileAsync(binPath, ['--version']);
    return true;
  } catch {
    return false;
  }
}

/**
 * Ensure an Apollo Router binary is available for e2e (download once into /tmp).
 * Uses a lock directory plus per-process staging and atomic rename so parallel
 * Jest workers never overwrite the shared tarball or hit `ETXTBSY`.
 * Mesh compose already emits a Router-ready connectors supergraph — no Rover step,
 * no Apollo-only SDL rewrite.
 */
export async function ensureApolloRouterBinary(
  version = process.env.APOLLO_ROUTER_VERSION || APOLLO_ROUTER_VERSION,
): Promise<string> {
  if (process.env.APOLLO_ROUTER_BIN) {
    return process.env.APOLLO_ROUTER_BIN;
  }
  if (process.platform !== 'linux') {
    throw new Error(
      `Apollo Router e2e downloads a Linux binary; set APOLLO_ROUTER_BIN on ${process.platform}`,
    );
  }
  const cacheDir = join(tmpdir(), `apollo-router-${version}`);
  const binPath = join(cacheDir, 'router');
  if (await isRouterReady(binPath)) {
    return binPath;
  }
  await mkdir(cacheDir, { recursive: true });
  const lockDir = join(cacheDir, '.download.lock');
  const deadline = Date.now() + LOCK_WAIT_TIMEOUT_MS;

  while (true) {
    if (await isRouterReady(binPath)) {
      return binPath;
    }
    try {
      await mkdir(lockDir);
      break;
    } catch (err: any) {
      if (err?.code !== 'EEXIST') {
        throw err;
      }
      if (Date.now() > deadline) {
        throw new Error(`Timed out waiting for Apollo Router download lock at ${lockDir}`);
      }
      try {
        const info = await stat(lockDir);
        if (Date.now() - info.mtimeMs > LOCK_STALE_MS) {
          await rm(lockDir, { recursive: true, force: true });
          continue;
        }
      } catch {
        // Lock was released while checking; retry immediately.
        continue;
      }
      await delay(LOCK_POLL_MS);
    }
  }

  let stageDir: string | undefined;
  try {
    if (await isRouterReady(binPath)) {
      return binPath;
    }
    stageDir = await mkdtemp(join(cacheDir, `.stage-${process.pid}-`));
    const arch = process.arch === 'arm64' ? 'aarch64' : 'x86_64';
    const url = `https://github.com/apollographql/router/releases/download/v${version}/router-v${version}-${arch}-unknown-linux-gnu.tar.gz`;
    const res = await fetch(url);
    if (!res.ok || !res.body) {
      throw new Error(`Failed to download Apollo Router: ${res.status} ${url}`);
    }
    const tarPath = join(stageDir, 'router.tar.gz');
    await pipeline(res.body as any, createWriteStream(tarPath));
    await execFileAsync('tar', ['-xzf', tarPath, '-C', stageDir, '--strip-components=1']);
    const stagedBin = join(stageDir, 'router');
    await chmod(stagedBin, 0o755);
    await execFileAsync(stagedBin, ['--version']);
    await rename(stagedBin, binPath);
    return binPath;
  } finally {
    if (stageDir) {
      await rm(stageDir, { recursive: true, force: true });
    }
    await rm(lockDir, { recursive: true, force: true });
  }
}
