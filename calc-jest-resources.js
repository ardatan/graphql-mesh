const { readFileSync } = require('fs');
const { availableParallelism, cpus, freemem, platform } = require('os');

const GiB = 1024 ** 3;
const MiB = 1024 ** 2;

// Linux'ta freemem() önbelleği boş bellek saymaz. MemAvailable, çekirdeğin
// gerçekten verebileceği belleği gösterir. WSL içinde bu, VM'in kendi sınırıdır.
function getAvailableMemoryBytes() {
  if (platform() === 'linux') {
    try {
      const match = /^MemAvailable:\s+(\d+)\s+kB$/m.exec(readFileSync('/proc/meminfo', 'utf8'));
      if (match) {
        return Number(match[1]) * 1024;
      }
    } catch {
      // /proc yoksa os.freemem()'e düş.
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

  // Jest ana süreci, işletim sistemi ve açık uygulamalar için pay bırak.
  const reservedBytes = Math.max(1.5 * GiB, Math.floor(availableBytes * 0.25));
  const usableBytes = Math.max(0, availableBytes - reservedBytes);

  // Bu repoda bir Jest işçisi babel + GraphQL şemasıyla kabaca 1 GB kullanıyor.
  const bytesPerWorker = 1 * GiB;
  const workersByMemory = Math.max(1, Math.floor(usableBytes / bytesPerWorker));
  const workersByCpu = Math.max(1, parallelism - 1);
  const maxWorkers = Math.min(workersByMemory, workersByCpu);

  // İşçi bu boyutu aşınca Jest onu kapatıp yenisini başlatır.
  const workerIdleMemoryLimit = Math.min(
    Math.max(512 * MiB, Math.floor(usableBytes / maxWorkers)),
    Math.floor(1.5 * GiB),
  );

  return { maxWorkers, workerIdleMemoryLimit };
};
