const { readFileSync } = require('fs');
const { availableParallelism, cpus, freemem, platform } = require('os');

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

// On Linux, freemem() does not count reclaimable cache as free memory. MemAvailable
// is the memory the kernel can actually give out. Inside WSL, that is the VM limit.
function getAvailableMemoryBytes() {
  if (platform() === 'linux') {
    try {
      const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(readFileSync('/proc/meminfo', 'utf8'));
      if (match) {
        return Number(match[1]) * 1024;
      }
    } catch {
      // Fall back to os.freemem() when /proc is unavailable.
    }
  }
  return freemem();
}

function getParallelism() {
  try {
    return Math.max(1, availableParallelism());
  } catch {
    return Math.max(1, cpus().length || 1);
  }
}

module.exports = function getJestResources() {
  const availableBytes = getAvailableMemoryBytes();
  const parallelism = getParallelism();

  // Leave room for the Jest main process, the operating system, and open apps.
  const reservedBytes = Math.max(1.5 * GiB, Math.floor(availableBytes * 0.25));
  const usableBytes = Math.max(0, availableBytes - reservedBytes);

  // In this repo, one Jest worker with Babel and a GraphQL schema uses about 1 GB.
  const bytesPerWorker = 1 * GiB;
  const workersByMemory = Math.max(1, Math.floor(usableBytes / bytesPerWorker));
  const workersByCpu = Math.max(1, parallelism - 1);
  const maxWorkers = Math.min(workersByMemory, workersByCpu);

  // When a worker exceeds this size, Jest stops it and starts a new one.
  const workerIdleMemoryLimit = Math.min(
    Math.max(512 * MiB, Math.floor(usableBytes / maxWorkers)),
    Math.floor(1.5 * GiB),
  );

  return { maxWorkers, workerIdleMemoryLimit };
};
