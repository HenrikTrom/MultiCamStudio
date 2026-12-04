import { readFile } from 'node:fs/promises';

// Linux /proc reports the workstation, including when MCCS runs in Docker.
export function createSystemMonitor({ read = readFile, intervalMs = 3000 } = {}) {
  let previousCpu = null;
  let current = { cpuPercent: null, ramUsedBytes: null, ramTotalBytes: null, updatedAt: null };
  let pending = null;
  const sample = () => {
    if (pending) return pending;
    pending = (async () => {
      try {
        const [stat, memory] = await Promise.all([read('/proc/stat', 'utf8'), read('/proc/meminfo', 'utf8')]);
        const cpuLine = stat.match(/^cpu\s+(.+)$/m);
        if (!cpuLine) throw new Error('CPU counters unavailable');
        // Guest counters are already included in user/nice. I/O wait is idle.
        const ticks = cpuLine[1].trim().split(/\s+/).slice(0, 8).map(Number);
        if (ticks.length < 5 || ticks.some((tick) => !Number.isFinite(tick) || tick < 0))
          throw new Error('Invalid CPU counters');
        const cpu = { total: ticks.reduce((sum, tick) => sum + tick, 0), idle: ticks[3] + ticks[4] };
        const elapsed = previousCpu ? cpu.total - previousCpu.total : 0;
        const idle = previousCpu ? cpu.idle - previousCpu.idle : 0;
        const cpuPercent = elapsed > 0 && idle >= 0 ? Math.max(0, Math.min(100, 100 * (elapsed - idle) / elapsed)) : null;
        previousCpu = cpu;
        const total = Number(memory.match(/^MemTotal:\s+(\d+)\s+kB$/m)?.[1]) * 1024;
        const available = Number(memory.match(/^MemAvailable:\s+(\d+)\s+kB$/m)?.[1]) * 1024;
        if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(available) || available < 0 || available > total)
          throw new Error('RAM counters unavailable');
        current = { cpuPercent, ramUsedBytes: total - available, ramTotalBytes: total, updatedAt: Date.now() };
      } catch {
        current = { cpuPercent: null, ramUsedBytes: null, ramTotalBytes: null, updatedAt: Date.now() };
        previousCpu = null;
      }
    })().finally(() => { pending = null; });
    return pending;
  };
  const ready = sample();
  const timer = setInterval(() => void sample(), intervalMs);
  timer.unref();
  return {
    status: async () => { await ready; return current; },
    close: async () => { clearInterval(timer); await pending; },
  };
}
