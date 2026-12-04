import assert from 'node:assert/strict';
import test from 'node:test';
import { createSystemMonitor } from '../server/system-status.mjs';

test('workstation usage samples CPU deltas and RAM availability, then stops sampling on close', async () => {
  let samples = 0;
  const monitor = createSystemMonitor({ intervalMs: 20, read: async (file) => {
    if (file === '/proc/meminfo') return 'MemTotal: 8000 kB\nMemFree: 1000 kB\nMemAvailable: 2000 kB\nCached: 3000 kB\n';
    samples++;
    return samples === 1 ? 'cpu 1000 0 0 1000 200 0 0 0 1000 0\n'
      : 'cpu 1100 0 0 1050 250 0 0 0 2000 0\n';
  } });
  try {
    const first = await monitor.status();
    assert.equal(first.cpuPercent, null, 'CPU needs two samples');
    assert.equal(first.ramUsedBytes, 6000 * 1024, 'Available RAM includes reclaimable caches');
    assert.equal(first.ramTotalBytes, 8000 * 1024);
    const deadline = Date.now() + 1000;
    let second;
    do {
      await new Promise(done => setTimeout(done, 2));
      second = await monitor.status();
      assert.ok(Date.now() < deadline);
    } while (second.updatedAt === first.updatedAt);
    assert.equal(second.cpuPercent, 50, 'Guest time is not counted twice and I/O wait is idle');
  } finally { await monitor.close(); }
  const stopped = samples;
  await new Promise(done => setTimeout(done, 40));
  assert.equal(samples, stopped);
});

test('missing or malformed workstation counters report unavailable usage', async () => {
  for (const read of [async () => { throw new Error('Unavailable'); }, async () => 'invalid']) {
    const monitor = createSystemMonitor({ read });
    try {
      const state = await monitor.status();
      assert.equal(state.cpuPercent, null);
      assert.equal(state.ramUsedBytes, null);
      assert.equal(state.ramTotalBytes, null);
    } finally { await monitor.close(); }
  }
});
