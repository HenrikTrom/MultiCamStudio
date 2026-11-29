// Run in the browser test image with dist mounted at /app-dist.
// All camera and workflow APIs are synthetic; no physical cameras are controlled.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';

const dist = resolve(process.env.MCCS_TEST_DIST || '/app-dist');
const server = createServer(async (request, response) => {
  const file = resolve(dist, '.' + new URL(request.url, 'http://localhost').pathname);
  if (file !== dist && !file.startsWith(dist + sep)) { response.writeHead(404).end(); return; }
  try {
    const contents = await readFile(file);
    response.writeHead(200, { 'Content-Type': { '.js': 'text/javascript', '.css': 'text/css',
      '.svg': 'image/svg+xml' }[extname(file)] || 'text/html' }).end(contents);
  } catch { response.writeHead(200, { 'Content-Type': 'text/html' }).end(await readFile(resolve(dist, 'index.html'))); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome', args: ['--no-sandbox'] });
try {
  const page = await browser.newPage({ viewport: { width: 1536, height: 1100 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let online = 0;
  let busy = false;
  let reject = false;
  let monitoring = true;
  let release;
  const finishRequest = async () => {
    const deadline = Date.now() + 5000;
    while (!release) {
      assert.ok(Date.now() < deadline, 'Camera request reached the mock service');
      await new Promise((done) => setTimeout(done, 10));
    }
    const done = release;
    release = undefined;
    done();
  };
  const calls = [];
  const logs = [];
  const append = (message, stream = 'stdout') => logs.push({ id: logs.length + 1, message, stream });
  await page.route('**/api/cameras', (route) => {
    if (!monitoring) return route.fulfill({ status: 503, json: { error: 'Monitor unavailable' } });
    return route.fulfill({ json: { cameras: [1, 2].map((id) => ({
      id: String(id), name: `Camera ${id}`, stream: `/api/cameras/${id}/stream`,
      codec: 'avc1.640028', width: 0, height: 0, fps: 30, topic: `/camera_${id}/image_raw`,
      online: id <= online, ready: false, preview_active: false,
      input_fps: id <= online ? 30 : 0, stream_fps: 0, publisher_count: 1,
      error: '', image_error: '',
    })) } });
  });
  await page.route('**/local-api/**', async (route) => {
    const url = new URL(route.request().url());
    const path = url.pathname;
    if (path === '/local-api/camera-stream/status') return route.fulfill({ json: {
      streaming: true, busy, service: '/test/cameras', rosDomainId: '97',
      logs: logs.filter((entry) => entry.id > Number(url.searchParams.get('after') || 0)),
    } });
    if (/\/camera-stream\/(start|stop)$/.test(path)) {
      const running = path.endsWith('/start');
      calls.push(running);
      busy = true;
      append(`[camera-control] Calling /test/cameras: data=${running}`);
      await new Promise((done) => { release = done; });
      busy = false;
      if (reject) {
        append('[camera-control] Driver refused acquisition', 'stderr');
        return route.fulfill({ status: 502, json: { error: 'Driver refused acquisition' } });
      }
      online = running ? 2 : 0;
      append(`[camera-control] Response: success=true, Acquisition ${running}`);
      return route.fulfill({ json: { requestedRunning: running } });
    }
    if (path === '/local-api/recorder/status') return route.fulfill({ json: { recording: false, logs: [] } });
    if (path === '/local-api/recorder/config') return route.fulfill({ json: {
      saveDirectory: '/data/recordings', cameras: [], topics: [], topicsError: '',
      timestamp: '2026-11-28-12-00-00', timeZone: 'Europe/Berlin', syncToleranceMs: 5,
    } });
    if (path === '/local-api/calibration/status') return route.fulfill({ json: { running: false,
      stages: { capture: 'pending', calibrate: 'pending', validate: 'pending' }, result: null, logs: [] } });
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const start = page.getByRole('button', { name: 'Start stream', exact: true });
  const stop = page.getByRole('button', { name: 'Stop stream', exact: true });
  const waitForState = async (count) => {
    await page.waitForFunction((count) => document.querySelector('.header-status strong')?.textContent === `${count} / 2 topics online` &&
      document.querySelector('.stream-controls button:first-child')?.disabled === (count > 0) &&
      document.querySelector('.stream-controls button:last-child')?.disabled === (count === 0), count);
  };
  const navigate = async (tab) => {
    await page.getByRole('button', { name: tab, exact: true }).click();
    await page.getByRole('heading', { name: tab, exact: true }).waitFor();
    assert.ok(await page.locator('.header-status').isVisible());
    assert.ok(await page.locator('.header-status').getByText('ROS 2 domain ID: 97', { exact: true }).isVisible());
    assert.ok(await start.isVisible());
    assert.ok(await stop.isVisible());
  };

  // A healthy preview process and advertised publishers alone do not mean cameras are running.
  await waitForState(0);
  await navigate('Record');
  await start.click();
  await page.waitForFunction(() => document.querySelector('.stream-controls')?.getAttribute('aria-busy') === 'true');
  assert.ok(await start.isDisabled());
  assert.ok(await stop.isDisabled());
  await navigate('Calibration');
  assert.ok(await start.isDisabled());
  await finishRequest();
  await waitForState(2);
  await page.getByText('[camera-control] Response: success=true, Acquisition true', { exact: true }).waitFor();
  for (const tab of ['Streamer', 'Record', 'Calibration']) {
    await navigate(tab);
    await waitForState(2);
    assert.ok(await page.getByText('[camera-control] Response: success=true, Acquisition true', { exact: true }).isVisible());
  }
  await stop.click();
  await page.waitForFunction(() => document.querySelector('.stream-controls')?.getAttribute('aria-busy') === 'true');
  await finishRequest();
  await waitForState(0);
  await page.getByText('[camera-control] Response: success=true, Acquisition false', { exact: true }).waitFor();
  assert.deepEqual(calls, [true, false]);

  // Partial and externally changed acquisition states update every tab.
  online = 1;
  await waitForState(1);
  await navigate('Record');
  await waitForState(1);
  reject = true;
  await stop.click();
  await page.waitForFunction(() => document.querySelector('.stream-controls')?.getAttribute('aria-busy') === 'true');
  await finishRequest();
  await waitForState(1);
  await page.getByText('[camera-control] Driver refused acquisition', { exact: true }).waitFor();
  await navigate('Streamer');
  assert.ok(await page.getByText('[camera-control] Driver refused acquisition', { exact: true }).isVisible());
  await page.screenshot({ path: '/artifacts/mccs-camera-controls-desktop.png', fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  for (const tab of ['Streamer', 'Record', 'Calibration']) {
    await navigate(tab);
    assert.ok(await page.locator('.header-status').isVisible());
    const bounds = await page.locator('.camera-service-controls').boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390, `Controls fit on mobile in ${tab}`);
  }
  await page.screenshot({ path: '/artifacts/mccs-camera-controls-mobile.png', fullPage: true });
  monitoring = false;
  await page.getByText('Camera monitoring unavailable', { exact: true }).waitFor();
  assert.ok(await start.isDisabled());
  assert.ok(await stop.isDisabled());
  monitoring = true;
  online = 0;
  await waitForState(0);
  assert.deepEqual(errors, []);
  console.log('PASS: shared controls and terminal output in all tabs; offline/online/partial state, pending requests, rejection, monitoring recovery, mobile layout');
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
