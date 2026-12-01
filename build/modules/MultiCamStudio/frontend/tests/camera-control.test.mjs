import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createCameraControl } from '../server/camera-control.mjs';

test('Camera service rejects overlapping calls and reports failures, timeouts and shutdown', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'mccs-camera-control-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const script = join(directory, 'service.mjs');
  await writeFile(script, `
console.log('Request received');
setTimeout(() => { console.error('Camera driver rejected the request'); process.exit(1); }, 250);
`);
  const logs = [];
  const control = createCameraControl({ python: process.execPath, cameraControlScript: script, cameraServiceAvailability: async () => true },
    (stream, message) => logs.push({ stream, message }));
  context.after(() => control.close());
  const pending = control.change(true);
  const failed = assert.rejects(pending, { message: 'Camera driver rejected the request', statusCode: 502 });
  assert.equal(control.busy, true);
  await assert.rejects(control.change(false), { statusCode: 409 });
  await failed;
  assert.equal(control.busy, false);
  assert.ok(logs.some((entry) => entry.stream === 'stdout' && entry.message.includes('Request received')));
  assert.ok(logs.some((entry) => entry.stream === 'stderr' && entry.message.includes('driver rejected')));

  await writeFile(script, 'setInterval(() => {}, 1000);');
  const timeoutLogs = [];
  const timed = createCameraControl({ python: process.execPath, cameraControlScript: script, cameraControlTimeout: 0.01, cameraServiceAvailability: async () => true },
    (stream, message) => timeoutLogs.push(message));
  context.after(() => timed.close());
  await assert.rejects(timed.change(false), /timed out/);
  assert.equal(timed.busy, false);
  assert.ok(timeoutLogs.some((message) => message.includes('timed out')));

  const cancelled = assert.rejects(control.change(false), /failed/);
  await control.close();
  await cancelled;
  await assert.rejects(control.change(true), { statusCode: 503 });

  const missing = createCameraControl({ python: join(directory, 'missing'), cameraControlScript: script, cameraServiceAvailability: async () => true }, () => {});
  await assert.rejects(missing.change(true), /ENOENT/);
  assert.equal(missing.busy, false);
});

test('Service availability watcher follows discovery without requesting acquisition changes', async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'mccs-service-watch-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  const script = join(directory, 'watch.mjs');
  await writeFile(script, `
if(!process.argv.includes('--watch'))throw new Error('Watcher must not call acquisition');
const status=(available)=>console.log(JSON.stringify({event:'service_status',available}));
status(false);setTimeout(()=>status(true),100);setTimeout(()=>status(false),1000);
setInterval(()=>{},1000);
`);
  const logs = [];
  const control = createCameraControl({ python: process.execPath, cameraControlScript: script },
    (stream, message) => logs.push(message));
  context.after(() => control.close());
  const waitFor = async (value) => {
    const deadline = Date.now() + 4000;
    while (await control.available() !== value) {
      assert.ok(Date.now() < deadline, `Service availability became ${value}`);
      await new Promise((done) => setTimeout(done, 20));
    }
  };
  await waitFor(true);
  await waitFor(false);
  assert.ok(logs.some((message) => message.includes('is available')));
  assert.ok(logs.some((message) => message.includes('is unavailable')));
  assert.ok(!logs.some((message) => message.includes('Calling')));
});
