import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { startMccs } from '../server/server.mjs';

const waitFor = async (check) => {
  const deadline = Date.now() + 12000;
  while (!await check()) {
    assert.ok(Date.now() < deadline, 'Timed out');
    await new Promise((done) => setTimeout(done, 100));
  }
};

test('GUI startup, camera service calls, preview lifecycle, crash recovery and configuration', { timeout: 25000 }, async (context) => {
  const directory = await mkdtemp(join(tmpdir(), 'mccs-web-'));
  context.after(() => rm(directory, { recursive: true, force: true }));
  await mkdir(join(directory, 'assets'));
  await writeFile(join(directory, 'index.html'), '<div id="root">MCCS GUI</div>');
  await writeFile(join(directory, 'assets/main.js'), 'console.log("MCCS")');
  // An independent docs directory also covers development's source bind mount.
  const docsDist = join(directory, 'documentation-build');
  await mkdir(join(docsDist, 'tutorials'), { recursive: true });
  await mkdir(join(docsDist, '_static'));
  await writeFile(join(docsDist, 'index.html'), '<h1>MCCS documentation</h1>');
  await writeFile(join(docsDist, 'tutorials/index.html'), '<h1>Tutorials</h1>');
  await writeFile(join(docsDist, 'search.html'), '<h1>Search documentation</h1>');
  await writeFile(join(docsDist, 'searchindex.js'), 'Search.setIndex({})');
  await writeFile(join(docsDist, '_static/style.css'), 'body { color: green; }');
  await writeFile(join(docsDist, '_static/setup.jpg'), 'image fixture');
  const config = join(directory, 'calibration.json');
  await writeFile(config, JSON.stringify({ serial_numbers: ['123'] }));
  const socket = createServer();
  await new Promise((done) => socket.listen(0, '127.0.0.1', done));
  const streamerPort = socket.address().port;
  await new Promise((done) => socket.close(done));
  const executable = join(directory, 'preview.mjs');
  await writeFile(executable, `#!${process.execPath}
import { createServer } from 'node:http';
let online = true;
const server = createServer((request, response) => {
  if (request.url.startsWith('/api/cameras/0/roi?')) {
    response.writeHead(200, {'Content-Type':'application/json'});
    response.end(JSON.stringify({method:request.method,url:request.url})); return;
  }
  if (request.url === '/api/fixture/offline') online = false;
  if (request.url === '/api/fixture/online') online = true;
  if (request.url === '/api/crash') { response.end('crashing'); setTimeout(() => process.exit(2), 10); return; }
  if (request.url.endsWith('/stream')) {
    response.writeHead(200, {'Content-Type': 'application/x-flir-fmp4'});
    response.write(Buffer.from([1,0,0,0,1,0,0,0,0,0,0,0,0,42]));
    const timer=setInterval(() => response.write(Buffer.from([2,0,0,0,1,0,0,0,0,0,0,0,1,43])),30);
    response.on('close',() => clearInterval(timer)); return;
  }
  response.writeHead(200, {'Content-Type':'application/json'});
  response.end(JSON.stringify(request.url === '/api/cameras' ? {cameras:[{id:'123',online,publisher_count:1,input_fps:online?60:0,stream_fps:30}]} : {status:'ok'}));
});
server.listen(Number(process.env.STREAMER_PORT),'127.0.0.1');
console.log('mock preview ready');
process.on('SIGTERM', () => {server.closeAllConnections();server.close(() => process.exit(0));});
`, { mode: 0o755 });
  const cameraControlScript = join(directory, 'camera-control.mjs');
  await writeFile(cameraControlScript, `
const args = process.argv.slice(2);
console.log('camera service args: ' + JSON.stringify(args));
console.log('Response: {"success":true,"message":"Camera acquisition changed"}');
`);
  let serviceAvailable = true;
  const app = await startMccs({ port: 0, streamerPort, executable, config, dist: directory, docsDist, host: '127.0.0.1',
    cameraServiceAvailability: async () => serviceAvailable,
    python: process.execPath, cameraControlScript, cameraService: '/test/cameras' });
  context.after(() => app.close());
  const base = `http://127.0.0.1:${app.server.address().port}`;
  const get = async (path) => (await fetch(base + path)).json();
  const post = async (path) => fetch(base + path, { method: 'POST' });
  const usageResponse = await fetch(base + '/local-api/system/status');
  assert.equal(usageResponse.status, 200);
  assert.match(usageResponse.headers.get('cache-control'), /no-store/);
  const usage = await usageResponse.json();
  assert.ok(usage.ramTotalBytes > 0);
  assert.ok(usage.ramUsedBytes >= 0 && usage.ramUsedBytes <= usage.ramTotalBytes);
  assert.ok(usage.cpuPercent === null || (usage.cpuPercent >= 0 && usage.cpuPercent <= 100));
  assert.ok(Number.isFinite(usage.updatedAt));
  assert.match(await (await fetch(base)).text(), /MCCS GUI/);
  const asset = await fetch(base + '/assets/main.js');
  assert.match(asset.headers.get('content-type'), /javascript/);
  assert.equal((await fetch(base + '/assets/missing.js')).status, 404);
  assert.equal((await fetch(base + '/..%2foutside.txt')).status, 404);
  const docsRedirect = await fetch(base + '/docs?from=gui', { redirect: 'manual' });
  assert.equal(docsRedirect.status, 308);
  assert.equal(docsRedirect.headers.get('location'), '/docs/?from=gui');
  assert.match(await (await fetch(base + '/docs/')).text(), /MCCS documentation/);
  assert.match(await (await fetch(base + '/docs/tutorials/')).text(), /Tutorials/);
  assert.match(await (await fetch(base + '/docs/search.html')).text(), /Search documentation/);
  for (const [path, type] of [['searchindex.js', 'javascript'], ['_static/style.css', 'text/css'], ['_static/setup.jpg', 'image/jpeg']]) {
    const response = await fetch(`${base}/docs/${path}`);
    assert.equal(response.status, 200);
    assert.ok(response.headers.get('content-type').includes(type));
  }
  const docsHead = await fetch(base + '/docs/', { method: 'HEAD' });
  assert.equal(docsHead.status, 200);
  assert.ok(Number(docsHead.headers.get('content-length')) > 0);
  assert.equal(await docsHead.text(), '');
  assert.equal((await fetch(base + '/docs/missing')).status, 404);
  assert.equal((await fetch(base + '/docs/missing.html')).status, 404);
  assert.equal((await fetch(base + '/docs/..%2fcalibration.json')).status, 404);
  await waitFor(async () => (await get('/healthz')).streaming);
  assert.equal((await get('/api/cameras')).cameras[0].input_fps, 60);
  const roi = await post('/api/cameras/0/roi?session=test&x=0.25&y=0.75&zoom=3');
  assert.deepEqual(await roi.json(), { method: 'POST', url: '/api/cameras/0/roi?session=test&x=0.25&y=0.75&zoom=3' });
  const stream = await fetch(base + '/api/cameras/0/stream');
  assert.equal(stream.headers.get('content-type'), 'application/x-flir-fmp4');
  const reader = stream.body.getReader();
  assert.equal((await reader.read()).value[0], 1);
  await reader.cancel();
  assert.deepEqual((await get('/local-api/config')).calibration.serial_numbers, ['123']);
  assert.equal((await get('/local-api/config')).ros.cameraControlService, '/test/cameras');
  assert.equal((await post('/local-api/recorder/start')).status, 400);
  for (const action of ['stop', 'start']) {
    const response = await post(`/local-api/camera-stream/${action}`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { requestedRunning: action === 'start' });
    assert.equal((await get('/healthz')).streaming, true, 'Camera control must preserve preview monitoring');
    assert.equal((await fetch(base + '/api/cameras')).status, 200);
  }
  const controlStatus = await get('/local-api/camera-stream/status');
  assert.equal(controlStatus.service, '/test/cameras');
  assert.equal(controlStatus.busy, false);
  assert.equal(controlStatus.serviceAvailable, true);
  const calls = controlStatus.logs.filter((entry) => entry.message.includes('camera service args:'));
  assert.equal(calls.length, 2);
  assert.match(calls[0].message, /"--service","\/test\/cameras","--running","false"/);
  assert.match(calls[1].message, /"--running","true"/);
  assert.ok(controlStatus.logs.some((entry) => entry.message.includes('Camera acquisition changed')));
  await get('/api/fixture/offline');
  for (const action of ['start', 'stop']) {
    const offline = await post(`/local-api/camera-stream/${action}`);
    assert.equal(offline.status, 200, 'Control must work while image topics are stopped');
  }
  assert.equal((await get('/local-api/camera-stream/status')).logs.filter((entry) => entry.message.includes('camera service args:')).length, 4);
  serviceAvailable = false;
  assert.equal((await get('/local-api/camera-stream/status')).serviceAvailable, false);
  assert.equal((await post('/local-api/camera-stream/start')).status, 503);
  serviceAvailable = true;
  await get('/api/fixture/online');
  await writeFile(cameraControlScript, "console.error('Camera driver unavailable'); process.exit(1);");
  const rejected = await post('/local-api/camera-stream/start');
  assert.equal(rejected.status, 502);
  assert.deepEqual(await rejected.json(), { error: 'Camera driver unavailable' });
  assert.equal((await get('/healthz')).streaming, true);
  await app.stop();
  assert.equal((await get('/healthz')).streaming, false);
  assert.match(await (await fetch(base)).text(), /MCCS GUI/);
  assert.equal((await fetch(base + '/api/cameras')).status, 503);
  await writeFile(cameraControlScript, "console.log('Response: success=true');");
  assert.equal((await post('/local-api/camera-stream/start')).status, 200, 'Control does not depend on the preview process');
  await app.start();
  assert.equal((await get('/healthz')).streaming, true);
  await fetch(base + '/api/crash');
  await waitFor(async () => (await get('/local-api/camera-stream/status')).logs.some((entry) => entry.message.includes('exited (2)')));
  await waitFor(async () => (await get('/healthz')).streaming);
  const logs = (await get('/local-api/camera-stream/status')).logs;
  assert.ok(logs.some((entry) => entry.message.includes('mock preview ready')));
  assert.deepEqual((await get(`/local-api/camera-stream/status?after=${logs.at(-1).id}`)).logs, []);
});
