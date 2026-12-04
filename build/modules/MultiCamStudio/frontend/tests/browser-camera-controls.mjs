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
let captureTimer;
try {
  const page = await browser.newPage({ viewport: { width: 1536, height: 1100 } });
  // Observe rendered camera markers without adding test state to the application.
  await page.addInitScript(() => {
    const arcs = new WeakMap();
    const originalArc = CanvasRenderingContext2D.prototype.arc;
    const originalFill = CanvasRenderingContext2D.prototype.fill;
    const originalClear = CanvasRenderingContext2D.prototype.clearRect;
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.classList.contains('calibration-3d-canvas')) this.canvas.__sceneCenters = {};
      return originalClear.apply(this, args);
    };
    CanvasRenderingContext2D.prototype.arc = function (x, y, ...args) {
      if (this.canvas.classList.contains('calibration-3d-canvas')) arcs.set(this, [x, y]);
      return originalArc.call(this, x, y, ...args);
    };
    CanvasRenderingContext2D.prototype.fill = function (...args) {
      if (this.canvas.classList.contains('calibration-3d-canvas') && arcs.has(this))
        this.canvas.__sceneCenters[this.fillStyle] = arcs.get(this);
      return originalFill.apply(this, args);
    };
  });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  let online = 0;
  let busy = false;
  let reject = false;
  let monitoring = true;
  let serviceAvailable = false;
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
  const calibrationCalls = [];
  const idleCalibration = () => ({ running: false, captureStartsAt: null,
    heatmaps: { session: '2026-11-30-09-49-57', cameras: ['101', '202'].map((serial) => ({
      serial, url: `/local-api/calibration/heatmaps/${serial}`, totalFrames: 30,
      detectedFrames: 28, corners: 1000, coveragePercent: 35, borderCoveragePercent: 4,
    })) },
    stages: { capture: 'pending', calibrate: 'pending', validate: 'pending' }, result: null, logs: [] });
  let calibration = idleCalibration();
  const systemReads = [];
  let systemCpu = 25;
  let calibrationStatusReads = 0;
  const calibrationData = { image_width: 640, image_height: 480, main_cam_serial: '101', CAMERAS: [
    { SerialNumber: '101', Intrinsic: [500, 0, 320, 0, 500, 240, 0, 0, 1],
      Extrinsic: [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1] },
    { SerialNumber: '202', Intrinsic: [500, 0, 320, 0, 500, 240, 0, 0, 1],
      Extrinsic: [1, 0, 0, -500, 0, 1, 0, 80, 0, 0, 1, 0, 0, 0, 0, 1] },
  ] };
  // The browser and backend may run on machines with different clocks.
  const serverTime = () => Date.now() - 86_400_000;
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
    if (path === '/local-api/system/status') {
      systemReads.push(Date.now());
      return route.fulfill({ json: { cpuPercent: systemCpu, ramUsedBytes: 8 * 2 ** 30,
        ramTotalBytes: 32 * 2 ** 30, updatedAt: Date.now() } });
    }
    if (path === '/local-api/camera-stream/status') return route.fulfill({ json: {
      streaming: true, busy, serviceAvailable, service: '/test/cameras', rosDomainId: '97',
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
      saveDirectory: '/data/recordings', cameras: [], topics: [1, 2].map((id) => ({
        name: `/camera_${id}/image_raw`, types: ['sensor_msgs/msg/Image'], camera: true, available: true,
      })), topicsError: '',
      timestamp: '2026-11-28-12-00-00', timeZone: 'Europe/Berlin', syncToleranceMs: 5,
    } });
    if (path === '/local-api/calibration/status') {
      calibrationStatusReads++;
      return route.fulfill({ json: { ...calibration, serverTime: serverTime() } });
    }
    if (path === '/local-api/calibration/latest-json') return route.fulfill({ json: calibrationData });
    if (path.startsWith('/local-api/calibration/views/')) {
      const thumbnail = url.searchParams.get('size') === 'thumbnail';
      const width = thumbnail ? 320 : 1920, height = thumbnail ? 180 : 1080;
      return route.fulfill({ contentType: 'image/svg+xml',
        body: `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}"><rect width="100%" height="100%" fill="#263c30"/><text x="80" y="100" fill="white">Camera ${path.split('/').at(-1)}</text></svg>` });
    }
    if (path === '/local-api/calibration/result') return route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1200" height="800"><rect width="1200" height="800" fill="#333"/><rect x="300" y="300" width="80" height="80" stroke="red" stroke-width="5"/></svg>',
    });
    if (path.startsWith('/local-api/calibration/heatmaps/')) return route.fulfill({
      contentType: 'image/svg+xml', body: '<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="928"><rect width="1024" height="928" fill="#171e1a"/><rect x="100" y="100" width="500" height="600" fill="#bb4477"/><text x="100" y="60" fill="white">Recorded corner coverage</text></svg>',
    });
    if (/\/calibration\/(run|validate|cancel)$/.test(path)) {
      const action = path.split('/').at(-1);
      const values = route.request().postDataJSON() || {};
      calibrationCalls.push({ action, values });
      clearTimeout(captureTimer);
      calibration = idleCalibration();
      if (action !== 'cancel') {
        calibration.running = true;
        if (action === 'validate') calibration.stages.validate = 'running';
        else if (values.delaySeconds === 0) calibration.stages.capture = 'running';
        else {
          calibration.captureStartsAt = serverTime() + values.delaySeconds * 1000;
          captureTimer = setTimeout(() => {
            calibration.captureStartsAt = null;
            calibration.stages.capture = 'running';
          }, values.delaySeconds * 1000);
        }
      }
      return route.fulfill({ status: action === 'cancel' ? 200 : 202, json: { running: calibration.running } });
    }
    return route.fulfill({ status: 404, json: {} });
  });
  await page.goto(`http://127.0.0.1:${server.address().port}`);
  const usage = page.getByLabel('Workstation usage', { exact: true });
  await usage.getByText('25%', { exact: true }).first().waitFor();
  systemCpu = 42;
  await usage.getByText('42%', { exact: true }).waitFor({ timeout: 5000 });
  assert.ok(systemReads.length >= 2);
  assert.ok(systemReads[1] - systemReads[0] >= 2700 && systemReads[1] - systemReads[0] < 4500,
    'Workstation usage refreshes every three seconds');
  const toggle = page.locator('.stream-controls button');
  const visualStyle = (locator) => locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return Object.fromEntries(['backgroundColor', 'color', 'borderTopColor', 'borderTopWidth', 'borderRadius',
      'paddingTop', 'paddingRight', 'paddingBottom', 'paddingLeft', 'fontSize', 'fontWeight', 'lineHeight', 'textAlign']
      .map((property) => [property, style[property]]));
  });
  const waitForState = async (count) => {
    await page.waitForFunction(({ count, available }) => document.querySelector('.header-status strong')?.textContent === `${count} / 2 topics online` &&
      document.querySelectorAll('.stream-controls button').length === 1 &&
      document.querySelector('.stream-controls button')?.textContent === (count > 0 ? 'Stop stream' : 'Start stream') &&
      document.querySelector('.stream-controls button')?.disabled === !available, { count, available: serviceAvailable });
  };
  const navigate = async (tab) => {
    await page.getByRole('button', { name: tab, exact: true }).click();
    await page.getByRole('heading', { name: tab, exact: true }).waitFor();
    assert.ok(await page.locator('.header-status').isVisible());
    assert.ok(await page.locator('.header-status').getByText('ROS 2 domain ID: 97', { exact: true }).isVisible());
    assert.equal(await toggle.count(), 1);
    assert.ok(await toggle.isVisible());
  };

  // A healthy preview process and advertised publishers alone do not mean cameras are running.
  await waitForState(0);
  await navigate('Record');
  assert.ok(await toggle.isDisabled());
  const recordFrame = page.getByRole('button', { name: 'Record frame', exact: true });
  assert.ok(await recordFrame.isDisabled());
  assert.match(await page.locator('#frame-topic-error').innerText(), /Cannot record frame.*camera_1.*camera_2/);
  const offlineErrorStyle = await visualStyle(page.locator('#frame-topic-error'));
  const serviceStatus = page.locator('#stream-service-status');
  assert.equal(await serviceStatus.innerText(), 'service /test/cameras unavailable');
  assert.equal(await serviceStatus.getAttribute('role'), 'status');
  const statusStyle = await visualStyle(serviceStatus);
  const statusChannels = statusStyle.color.match(/\d+/g).slice(0, 3).map(Number);
  assert.ok(Math.max(...statusChannels) - Math.min(...statusChannels) < 15, 'Optional service status is grey');
  assert.equal(statusStyle.borderTopWidth, '0px');
  await page.screenshot({ path: '/artifacts/mccs-offline-record-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.locator('.page').evaluate((element) => element.scrollWidth <= element.clientWidth), 'Record error fits on mobile');
  await page.screenshot({ path: '/artifacts/mccs-offline-record-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1536, height: 1100 });
  await navigate('Multi Camera Calibration');
  const offlineRun = page.getByRole('button', { name: 'Record and Calibrate', exact: true });
  const offlineQuick = page.getByRole('button', { name: 'Quick validation', exact: true });
  for (const button of [toggle, offlineRun, offlineQuick]) {
    assert.ok(await button.isDisabled());
    const color = await button.evaluate((element) => getComputedStyle(element).backgroundColor);
    const channels = color.match(/\d+/g).slice(0, 3).map(Number);
    assert.ok(Math.max(...channels) - Math.min(...channels) < 15, `Offline action is grey: ${color}`);
    await button.evaluate((element) => element.click());
  }
  assert.deepEqual(calls, []);
  assert.deepEqual(calibrationCalls, []);
  assert.equal(await serviceStatus.innerText(), 'service /test/cameras unavailable');
  assert.match(await page.locator('#calibration-topic-error').innerText(), /Cannot run calibration.*camera_1.*camera_2/);
  assert.match(await page.locator('#validation-topic-error').innerText(), /Cannot run quick validation.*camera_1.*camera_2/);
  assert.deepEqual(await visualStyle(page.locator('#calibration-topic-error')), offlineErrorStyle);
  assert.deepEqual(await visualStyle(page.locator('#validation-topic-error')), offlineErrorStyle);
  await page.screenshot({ path: '/artifacts/mccs-offline-actions-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await page.locator('.page').evaluate((element) => element.scrollWidth <= element.clientWidth), 'Offline messages fit on mobile');
  await page.screenshot({ path: '/artifacts/mccs-offline-actions-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1536, height: 1100 });
  serviceAvailable = true;
  for (const tab of ['Streamer', 'Record', 'Multi Camera Calibration']) {
    await navigate(tab);
    await waitForState(0);
    assert.ok(await toggle.isEnabled(), 'Start is enabled with no images if the control service is available');
  }
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('.stream-controls')?.getAttribute('aria-busy') === 'true');
  await finishRequest();
  await waitForState(2);
  assert.ok(await offlineRun.isEnabled());
  assert.ok(await offlineQuick.isEnabled());
  assert.equal(await page.locator('#calibration-topic-error').count(), 0);
  const enabledCalibrationStyle = await visualStyle(offlineRun);
  assert.deepEqual(await visualStyle(offlineQuick), enabledCalibrationStyle);
  await navigate('Record');
  await page.waitForFunction(() => !document.querySelector('.record-frame-button')?.disabled);
  assert.deepEqual(await visualStyle(recordFrame), enabledCalibrationStyle, 'Enabled capture actions share one style');
  assert.deepEqual(await visualStyle(page.getByRole('button', { name: 'Start ROS bag', exact: true })),
    enabledCalibrationStyle, 'Start ROS bag shares the capture-action style');
  assert.equal(await page.locator('#frame-topic-error').count(), 0);
  for (const tab of ['Streamer', 'Record', 'Multi Camera Calibration']) {
    await navigate(tab);
    await waitForState(2);
  }
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('.stream-controls')?.getAttribute('aria-busy') === 'true');
  assert.ok(await toggle.isEnabled(), 'Pending calls do not grey out an available service');
  await toggle.click();
  assert.deepEqual(calls, [true, false], 'Repeated clicks cannot submit overlapping service calls');
  await navigate('Record');
  await navigate('Multi Camera Calibration');
  assert.ok(await toggle.isEnabled());
  await finishRequest();
  await waitForState(0);
  await page.getByText('[camera-control] Response: success=true, Acquisition false', { exact: true }).waitFor();
  assert.deepEqual(calls, [true, false]);
  assert.ok(await toggle.isEnabled(), 'Stopping the stream must leave Start enabled');
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('.stream-controls')?.getAttribute('aria-busy') === 'true');
  await finishRequest();
  await waitForState(2);
  assert.deepEqual(calls, [true, false, true], 'A stopped stream can be restarted');

  // Partial and externally changed acquisition states update every tab.
  online = 1;
  await waitForState(1);
  assert.ok(await offlineRun.isDisabled());
  assert.ok(await offlineQuick.isDisabled());
  assert.match(await page.locator('#calibration-topic-error').innerText(), /camera_2/);
  assert.ok(await toggle.isEnabled(), 'Stop stays available while at least one camera is delivering images');
  await navigate('Record');
  await waitForState(1);
  assert.ok(await recordFrame.isDisabled(), 'A missing camera prevents synchronized frame capture');
  assert.match(await page.locator('#frame-topic-error').innerText(), /camera_2/);
  reject = true;
  await toggle.click();
  await page.waitForFunction(() => document.querySelector('.stream-controls')?.getAttribute('aria-busy') === 'true');
  await finishRequest();
  await waitForState(1);
  await page.getByText('[camera-control] Driver refused acquisition', { exact: true }).waitFor();
  await navigate('Streamer');
  assert.ok(await page.getByText('[camera-control] Driver refused acquisition', { exact: true }).isVisible());
  await page.screenshot({ path: '/artifacts/mccs-camera-controls-desktop.png', fullPage: true });

  await page.setViewportSize({ width: 390, height: 844 });
  for (const tab of ['Streamer', 'Record', 'Multi Camera Calibration']) {
    await navigate(tab);
    assert.ok(await page.locator('.header-status').isVisible());
    const bounds = await page.locator('.camera-service-controls').boundingBox();
    assert.ok(bounds.x >= 0 && bounds.x + bounds.width <= 390, `Controls fit on mobile in ${tab}`);
  }
  await page.screenshot({ path: '/artifacts/mccs-camera-controls-mobile.png', fullPage: true });
  monitoring = false;
  await page.getByText('Camera monitoring unavailable', { exact: true }).waitFor();
  assert.ok(await toggle.isEnabled(), 'Preview monitoring failure does not block an available control service');
  serviceAvailable = false;
  await page.waitForFunction(() => document.querySelector('.stream-controls button')?.disabled);
  assert.equal(await serviceStatus.innerText(), 'service /test/cameras unavailable');
  serviceAvailable = true;
  monitoring = true;
  online = 2;
  await waitForState(2);

  await page.setViewportSize({ width: 1536, height: 1100 });
  await navigate('Multi Camera Calibration');
  const run = page.getByRole('button', { name: 'Record and Calibrate', exact: true });
  const quick = page.getByRole('button', { name: 'Quick validation', exact: true });
  const delay = page.getByLabel('Capture delay (seconds)', { exact: true });
  const countdown = page.getByRole('timer');
  const cancel = page.getByRole('button', { name: 'Cancel calibration', exact: true });
  const validationOption = page.getByLabel('Validate after calibration', { exact: true });
  assert.ok(await validationOption.isChecked(), 'Validation is enabled by default');
  assert.equal(await delay.inputValue(), '10');
  assert.equal(await countdown.count(), 0, 'Countdown is absent before Record and Calibrate');
  await run.click();
  await countdown.waitFor({ state: 'visible' });
  assert.deepEqual(calibrationCalls.at(-1), { action: 'run', values: { delaySeconds: 10, validate: true } });
  assert.ok(await validationOption.isDisabled());
  assert.ok(await delay.isDisabled());
  assert.ok(await quick.isDisabled());
  assert.equal(await page.locator('.step').first().getByRole('timer').count(), 1);
  assert.equal(await countdown.evaluate((element) => element.getAnimations()[0]?.playState), 'running');
  await page.screenshot({ path: '/artifacts/mccs-calibration-countdown-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  const strip = page.locator('.step-strip');
  assert.ok(await strip.evaluate((element) => element.scrollWidth <= element.clientWidth), 'Countdown fits on mobile');
  await page.screenshot({ path: '/artifacts/mccs-calibration-countdown-mobile.png', fullPage: true });
  online = 0;
  await waitForState(0);
  assert.ok(await quick.isDisabled());
  assert.ok(await cancel.isEnabled(), 'Offline topics must not prevent cancelling an active calibration');
  assert.ok(await page.locator('#calibration-topic-error').isVisible());
  await cancel.click();
  await countdown.waitFor({ state: 'hidden' });
  online = 2;
  await waitForState(2);
  await delay.fill('3');
  await run.click();
  await countdown.waitFor({ state: 'visible' });
  await navigate('Record');
  await navigate('Multi Camera Calibration');
  assert.equal(await delay.inputValue(), '3', 'Delay is remembered across tab changes');
  await countdown.waitFor({ state: 'visible' });
  await page.waitForFunction(() => document.querySelector('[role="timer"]')?.textContent === '1');
  await countdown.waitFor({ state: 'hidden', timeout: 6000 });
  await page.locator('.step').first().getByText('running', { exact: true }).waitFor({ state: 'attached' });
  await cancel.click();
  await quick.click();
  assert.equal(calibrationCalls.at(-1).action, 'validate');
  assert.equal(await countdown.count(), 0, 'Quick validation has no countdown');
  await cancel.click();
  await delay.fill('0');
  await run.click();
  await page.locator('.step').first().getByText('running', { exact: true }).waitFor({ state: 'attached' });
  assert.equal(await countdown.count(), 0, 'Zero delay starts capture without a countdown');
  await cancel.click();
  for (const invalid of ['-1', '301', '1.5']) {
    await delay.fill(invalid);
    assert.ok(await run.isDisabled());
  }
  await delay.fill('0');
  await validationOption.uncheck();
  await run.click();
  assert.deepEqual(calibrationCalls.at(-1), { action: 'run', values: { delaySeconds: 0, validate: false } });
  await cancel.click();
  await navigate('Record');
  await navigate('Multi Camera Calibration');
  assert.equal(await validationOption.isChecked(), false, 'Validation preference survives tab changes');

  // Failed detection must show the duplicate marker images, with the right legend.
  calibration = { ...idleCalibration(), stages: { capture: 'pending', calibrate: 'pending', validate: 'error' },
    result: { success: false, resultAvailable: true, previewKind: 'duplicate-markers', finishedAt: 1,
      error: 'Duplicate ArUco marker IDs detected (camera 101: IDs 17). Cover extra markers.' } };
  const diagnostic = page.getByRole('img', { name: 'Validation camera images with duplicate marker IDs highlighted in red', exact: true });
  await diagnostic.waitFor();
  await page.waitForFunction(() => document.querySelector('.calibration-result')?.naturalWidth > 0);
  assert.ok(await page.getByText('Red boxes: duplicate marker IDs · Click the preview to enlarge', { exact: true }).isVisible());
  assert.equal(await page.getByText('Green: detected corners · Red: reprojected corners', { exact: true }).count(), 0);
  assert.ok(await page.getByRole('status').filter({ hasText: 'Duplicate ArUco' }).isVisible());
  assert.equal(await page.getByText(/Mean triangulated reprojection error:/).count(), 0);
  await diagnostic.click();
  assert.ok(await page.getByRole('dialog', { name: 'Validation preview' }).isVisible());
  await page.screenshot({ path: '/artifacts/mccs-duplicate-markers-preview.png', fullPage: true });
  await page.keyboard.press('Escape');
  calibration.result = { success: true, resultAvailable: true, finishedAt: 2,
    report: { mean_reprojection_error_px: 0.2, points: 57,
      camera_colors: [{ serial: '101', color: '#ef767a' }, { serial: '202', color: '#62b6ff' }] } };
  await page.getByRole('img', { name: 'Calibration reprojection for each camera', exact: true }).waitFor();
  const legend = page.getByLabel('Reprojection camera colors');
  await legend.waitFor();
  assert.deepEqual(await legend.locator('span').allTextContents(), ['101', '202']);
  assert.deepEqual(await legend.locator('i').evaluateAll((dots) => dots.map((dot) => dot.style.backgroundColor)),
    ['rgb(239, 118, 122)', 'rgb(98, 182, 255)']);
  await page.screenshot({ path: '/artifacts/mccs-reprojection-legend.png', fullPage: true });
  assert.ok(await page.getByText('Circles: detected · Colored crosses: reprojected', { exact: true }).isVisible());
  assert.ok(await page.getByText('Mean triangulated reprojection error: 0.20 px · 57 shared corners', { exact: true }).isVisible());

  await page.setViewportSize({ width: 1536, height: 1100 });
  calibration.result.report.preview_views = ['101', '202', '303', '404', '505'].map((serial, index) => ({
    serial, file: `view-${index}-hd.jpg`, thumbnail_file: `view-${index}-thumbnail.jpg`,
  }));
  await page.locator('.validation-view-grid').waitFor();
  assert.equal(await page.locator('.validation-camera-view').count(), 5);
  const assertCompactGrid = async (columns) => {
    const tiles = await page.locator('.validation-camera-view').evaluateAll((buttons) => buttons.map((button) => {
      const tile = button.getBoundingClientRect();
      const image = button.querySelector('img');
      const bounds = image.getBoundingClientRect();
      return { x: tile.x, y: tile.y, width: tile.width, imageHeight: bounds.height, src: image.src };
    }));
    assert.ok(tiles[1].x > tiles[0].x && tiles[1].y === tiles[0].y, 'Camera thumbnails share a row');
    assert.ok(tiles[columns].y > tiles[0].y && tiles[columns].x === tiles[0].x, 'Additional cameras wrap into rows');
    assert.ok(tiles.every((tile) => tile.width <= 160 && tile.imageHeight <= 90), 'Pre-click previews remain compact');
    assert.ok(tiles.every((tile) => tile.src.includes('size=thumbnail')), 'The grid uses small thumbnail assets');
  };
  await assertCompactGrid(3);
  for (const serial of ['101', '202']) {
    const tile = page.getByRole('button', { name: `Enlarge validation for camera ${serial}` });
    await tile.click();
    const viewer = page.getByRole('dialog', { name: `Camera ${serial} · Validation` });
    await viewer.waitFor();
    await page.waitForFunction(() => document.querySelector('.validation-image-dialog img')?.naturalWidth === 1920);
    assert.equal(await viewer.locator('img').count(), 1, 'Fullscreen contains only the selected camera');
    assert.ok((await viewer.locator('img').getAttribute('src')).includes(`/views/${serial}?size=hd`));
    const fitted = await viewer.locator('img').boundingBox();
    await viewer.getByRole('button', { name: 'Zoom in', exact: true }).click();
    assert.ok((await viewer.locator('img').boundingBox()).width > fitted.width);
    await viewer.getByRole('button', { name: 'Actual size', exact: true }).click();
    assert.equal((await viewer.locator('img').boundingBox()).width, 1920);
    if (serial === '101') {
      const viewport = viewer.locator('.validation-image-viewport');
      const position = () => viewport.evaluate((element) => ({ left: element.scrollLeft, top: element.scrollTop }));
      const bounds = await viewport.boundingBox();
      const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
      assert.equal(await viewport.evaluate((element) => getComputedStyle(element).cursor), 'grab');
      const before = await position();
      await page.mouse.move(x, y);
      await page.mouse.down({ button: 'left' });
      assert.equal(await viewport.evaluate((element) => getComputedStyle(element).cursor), 'grabbing');
      await page.mouse.move(x - 80, y - 50, { steps: 6 });
      const dragged = await position();
      assert.equal(dragged.left - before.left, 80, 'Left-drag pans horizontally with the image');
      assert.equal(dragged.top - before.top, 50, 'Left-drag pans vertically with the image');
      await page.mouse.move(x - 50, y - 30, { steps: 4 });
      const reversed = await position();
      assert.equal(reversed.left - before.left, 50, 'Dragging back reverses horizontal pan');
      assert.equal(reversed.top - before.top, 30, 'Dragging back reverses vertical pan');
      // Capture keeps the gesture active outside the image viewport and ends it
      // on release there, so subsequent mouse movement cannot leave it stuck.
      await page.mouse.move(x - 50, 10, { steps: 4 });
      await page.mouse.up({ button: 'left' });
      const released = await position();
      await page.mouse.move(x, y, { steps: 4 });
      assert.deepEqual(await position(), released, 'Releasing outside the viewport stops panning');
      assert.equal(await viewport.evaluate((element) => element.classList.contains('panning')), false);
      await page.mouse.down({ button: 'right' });
      await page.mouse.move(x - 30, y - 20, { steps: 4 });
      await page.mouse.up({ button: 'right' });
      assert.deepEqual(await position(), released, 'Right-drag does not pan the validation image');
    }
    await viewer.getByRole('button', { name: 'Fit to screen', exact: true }).click();
    assert.equal((await viewer.locator('img').boundingBox()).width, fitted.width);
    assert.equal(await viewer.locator('.validation-image-viewport').evaluate((element) => element.classList.contains('can-pan')), false,
      'A fitted image does not advertise panning');
    await page.keyboard.press('Escape');
    await viewer.waitFor({ state: 'hidden' });
    assert.ok(await tile.evaluate((button) => button === document.activeElement), 'Closing restores keyboard focus');
  }
  await page.screenshot({ path: '/artifacts/mccs-validation-camera-grid.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Enlarge validation for camera 202' }).click();
  const mobileViewer = page.getByRole('dialog', { name: 'Camera 202 · Validation' });
  await mobileViewer.waitFor();
  assert.equal(Math.round((await mobileViewer.boundingBox()).width), 390);
  await mobileViewer.getByRole('button', { name: 'Zoom in', exact: true }).click();
  await mobileViewer.getByRole('button', { name: 'Next camera', exact: true }).click();
  await page.getByRole('dialog', { name: 'Camera 303 · Validation' }).waitFor();
  await page.waitForFunction(() => document.querySelector('.validation-image-dialog img')?.naturalWidth === 1920);
  assert.equal(await page.getByRole('dialog').locator('img').count(), 1);
  assert.ok((await page.getByRole('dialog').locator('img').getAttribute('src')).includes('/views/303?size=hd'));
  assert.ok(await page.getByRole('dialog').getByRole('button', { name: 'Zoom out', exact: true }).isDisabled(), 'Changing cameras resets zoom to fit');
  await page.getByRole('dialog').getByRole('button', { name: 'Previous camera', exact: true }).click();
  await mobileViewer.waitFor();
  await page.keyboard.press('ArrowLeft');
  await page.getByRole('dialog', { name: 'Camera 101 · Validation' }).waitFor();
  await page.keyboard.press('ArrowLeft');
  await page.getByRole('dialog', { name: 'Camera 505 · Validation' }).waitFor();
  await page.getByRole('dialog').getByRole('button', { name: 'Next camera', exact: true }).click();
  await page.getByRole('dialog', { name: 'Camera 101 · Validation' }).waitFor();
  await page.keyboard.press('ArrowRight');
  await mobileViewer.waitFor();
  await page.screenshot({ path: '/artifacts/mccs-validation-camera-zoom-mobile.png' });
  await mobileViewer.getByRole('button', { name: 'Close validation image', exact: true }).click();
  await assertCompactGrid(2);
  await page.setViewportSize({ width: 1536, height: 1100 });

  // Both secure clipboard writes and the HTTP/denied-permission fallback copy
  // the exact JSON, report success only when it was copied, and restore focus.
  calibration = { ...calibration, stages: { capture: 'success', calibrate: 'success', validate: 'skipped' },
    result: { success: true, error: '', resultAvailable: false, validation: 'skipped', finishedAt: 10 } };
  await page.getByText('Calibration computed. Validation skipped.', { exact: true }).waitFor();
  assert.ok(await page.getByRole('button', { name: '3D view', exact: true }).isEnabled());
  assert.ok(await page.getByRole('button', { name: 'Copy calibration', exact: true }).isEnabled());
  assert.equal(await page.locator('.validation-preview img').count(), 0, 'Skipping validation has no stale preview');
  await page.screenshot({ path: '/artifacts/mccs-validation-optional.png', fullPage: true });
  await page.evaluate(() => {
    window.__copiedText = '';
    window.__selectionCopies = [];
    Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: { writeText: async (text) => { window.__copiedText = text; } } });
    document.addEventListener('copy', () => window.__selectionCopies.push(document.getSelection().toString()));
  });
  await page.getByRole('button', { name: 'Copy calibration', exact: true }).click();
  await page.getByRole('button', { name: 'Copied', exact: true }).waitFor();
  assert.deepEqual(JSON.parse(await page.evaluate(() => window.__copiedText)), calibrationData);
  for (const unavailable of [true, false]) {
    const previousCopies = await page.evaluate(() => window.__selectionCopies.length);
    await page.evaluate((unavailable) => Object.defineProperty(navigator, 'clipboard', { configurable: true,
      value: unavailable ? undefined : { writeText: async () => { throw new Error('Permission denied'); } } }), unavailable);
    await page.getByRole('button', { name: 'Copied', exact: true }).click();
    await page.getByRole('button', { name: 'Copied', exact: true }).waitFor();
    await page.waitForFunction((previous) => window.__selectionCopies.length > previous, previousCopies);
    const copied = await page.evaluate(() => window.__selectionCopies.at(-1));
    assert.deepEqual(JSON.parse(copied), calibrationData);
    assert.equal(await page.locator('textarea').count(), 0);
    assert.ok(await page.getByRole('button', { name: 'Copied', exact: true }).evaluate((button) => document.activeElement === button));
  }
  await page.evaluate(() => {
    window.__originalExecCommand = document.execCommand;
    document.execCommand = () => false;
  });
  await page.getByRole('button', { name: 'Copied', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Clipboard access was denied by the browser' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Copied', exact: true }).count(), 0);
  assert.equal(await page.locator('textarea').count(), 0);
  await page.evaluate(() => { document.execCommand = window.__originalExecCommand; });

  for (const name of ['Hand-Eye Calibration', 'Robot-Camera Calibration', 'Stereo Camera Calibration', 'Color Calibration']) {
    await page.getByRole('button', { name, exact: true }).click();
    await page.getByRole('heading', { name, exact: true }).waitFor();
    await page.getByRole('status').filter({ hasText: 'Under construction' }).waitFor();
    assert.equal(await page.getByRole('button', { name: 'Record and Calibrate', exact: true }).count(), 0);
  }
  await navigate('Multi Camera Calibration');

  await page.setViewportSize({ width: 1536, height: 1100 });
  const heatmaps = page.getByRole('region', { name: 'Corner coverage heatmaps' });
  await heatmaps.waitFor();
  assert.equal(await heatmaps.locator('img').count(), 2);
  await page.waitForFunction(() => [...document.querySelectorAll('.calibration-heatmap img')].every((image) => image.naturalWidth > 0));
  assert.ok((await heatmaps.locator('img').first().boundingBox()).width < 300, 'Heatmaps remain miniature previews');
  const position = await page.evaluate(() => ({
    panels: document.querySelector('.two-column-layout').getBoundingClientRect().bottom,
    heatmapTop: document.querySelector('.calibration-heatmaps').getBoundingClientRect().top,
    heatmapBottom: document.querySelector('.calibration-heatmaps').getBoundingClientRect().bottom,
    terminal: document.querySelector('.log-panel').getBoundingClientRect().top,
  }));
  assert.ok(position.heatmapTop >= position.panels && position.heatmapBottom <= position.terminal);
  await page.getByRole('button', { name: 'Enlarge corner coverage for camera 101' }).click();
  const enlarged = page.getByRole('button', { name: 'Close corner coverage for camera 101' });
  await enlarged.waitFor();
  assert.ok((await enlarged.boundingBox()).width > 1000);
  await page.keyboard.press('Escape');
  await enlarged.waitFor({ state: 'hidden' });
  await page.getByRole('button', { name: 'Enlarge corner coverage for camera 202' }).click();
  await page.getByRole('button', { name: 'Close corner coverage for camera 202' }).click();
  await page.screenshot({ path: '/artifacts/mccs-calibration-heatmaps-desktop.png', fullPage: true });
  await page.setViewportSize({ width: 390, height: 844 });
  assert.ok(await heatmaps.evaluate((element) => element.scrollWidth <= element.clientWidth), 'Heatmaps fit on mobile');
  await page.screenshot({ path: '/artifacts/mccs-calibration-heatmaps-mobile.png', fullPage: true });
  await page.setViewportSize({ width: 1536, height: 1100 });
  await page.getByRole('button', { name: '3D view', exact: true }).click();
  const scene = page.getByLabel('3D camera scene', { exact: true });
  await scene.waitFor();
  await page.waitForFunction(() => {
    const canvas = document.querySelector('.calibration-3d-canvas');
    const ratio = window.devicePixelRatio || 1;
    return canvas && canvas.width === Math.floor(canvas.clientWidth * ratio) &&
      canvas.height === Math.floor(canvas.clientHeight * ratio) &&
      canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data.some((value) => value !== 0);
  });
  calibrationData.CAMERAS.push({ ...calibrationData.CAMERAS[0], SerialNumber: '303' });
  calibration.result.finishedAt = 11;
  const newCamera = page.locator('.camera-reference-tabs').getByRole('button', { name: '303', exact: true });
  await newCamera.waitFor();
  calibrationData.CAMERAS.pop();
  calibration.result.finishedAt = 12;
  await newCamera.waitFor({ state: 'hidden' });
  const settle = () => page.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const snapshot = () => scene.evaluate((canvas) => {
    const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
    let left = canvas.width, top = canvas.height, right = 0, bottom = 0;
    for (let y = 0; y < canvas.height; y++) for (let x = 0; x < canvas.width; x++) {
      if (pixels[(y * canvas.width + x) * 4 + 3] > 0) {
        left = Math.min(left, x); right = Math.max(right, x);
        top = Math.min(top, y); bottom = Math.max(bottom, y);
      }
    }
    return { image: canvas.toDataURL(), left, top, right, bottom,
      centers: canvas.__sceneCenters, viewportCenter: [canvas.clientWidth / 2, canvas.clientHeight / 2] };
  });
  const drag = async (button, dx, dy, point) => {
    const bounds = await scene.boundingBox();
    const x = bounds.x + (point?.[0] ?? bounds.width / 2), y = bounds.y + (point?.[1] ?? bounds.height / 2);
    await page.mouse.move(x, y);
    await page.mouse.down({ button });
    await page.mouse.move(x + dx, y + dy, { steps: 8 });
    await page.mouse.up({ button });
    await settle();
  };
  const initial = await snapshot();
  await drag('left', 60, 30);
  assert.deepEqual(await snapshot(), initial, 'Old left-drag behavior is removed');
  const reference = page.locator('.camera-reference-tabs').getByRole('button', { name: '202', exact: true });
  await reference.click();
  await settle();
  const selected = await snapshot();
  assert.deepEqual(selected.centers['#5f8ed6'], selected.viewportCenter, 'Serial number selects that camera origin');
  const reads = calibrationStatusReads;
  const deadline = Date.now() + 6000;
  while (calibrationStatusReads < reads + 3) {
    assert.ok(Date.now() < deadline, 'Status polling continues while the 3D view is open');
    await new Promise((done) => setTimeout(done, 100));
  }
  await settle();
  assert.equal(await reference.getAttribute('aria-pressed'), 'true', 'Polling must not reset the selected camera');
  assert.deepEqual(await snapshot(), selected, 'Polling must not reset the reference frame');
  await drag('right', 90, 45);
  const rotated = await snapshot();
  assert.notEqual(rotated.image, selected.image, 'Right-drag rotates the scene');
  assert.deepEqual(rotated.centers['#5f8ed6'], rotated.viewportCenter, 'Rotation initially uses the camera origin');
  assert.equal(await scene.evaluate((canvas) => canvas.dispatchEvent(new MouseEvent('contextmenu',
    { bubbles: true, cancelable: true, button: 2 }))), false, 'Context menu is suppressed');
  await drag('middle', 48, 24);
  const panned = await snapshot();
  assert.ok(Math.abs(panned.centers['#5f8ed6'][0] - rotated.centers['#5f8ed6'][0] - 48) < 0.01);
  assert.ok(Math.abs(panned.centers['#5f8ed6'][1] - rotated.centers['#5f8ed6'][1] - 24) < 0.01);
  await drag('right', 180, 60);
  const orbited = await snapshot();
  assert.ok(Math.hypot(orbited.centers['#5f8ed6'][0] - panned.centers['#5f8ed6'][0],
    orbited.centers['#5f8ed6'][1] - panned.centers['#5f8ed6'][1]) > 2,
  'After panning, rotation orbits a new 3D center instead of the selected camera');
  await page.mouse.wheel(0, -240);
  await settle();
  const zoomed = await snapshot();
  assert.ok(zoomed.right - zoomed.left > orbited.right - orbited.left, 'Wheel up zooms in');
  await page.mouse.wheel(0, 240);
  await settle();
  const zoomedOut = await snapshot();
  assert.ok(Math.abs((zoomedOut.right - zoomedOut.left) - (orbited.right - orbited.left)) <= 1, 'Wheel down zooms out');
  await page.mouse.move(50, 50);
  await settle();
  assert.deepEqual(await snapshot(), zoomedOut, 'Releasing the mouse ends dragging');
  await reference.click();
  await settle();
  assert.deepEqual(await snapshot(), selected, 'Clicking the selected serial resets the translated orbit center');
  // Full vertical revolutions must pass through inversion and return without a pole limit.
  for (let turn = 0; turn < 4; turn++) {
    await drag('right', 0, 180);
    if (turn === 1) {
      const inverted = await snapshot();
      assert.ok((inverted.centers['#4fa574'][1] - inverted.viewportCenter[1]) *
        (selected.centers['#4fa574'][1] - selected.viewportCenter[1]) < 0, 'Vertical rotation passes 180 degrees');
    }
  }
  const fullTurn = await snapshot();
  assert.ok(Math.hypot(...fullTurn.centers['#4fa574'].map((value, index) => value - selected.centers['#4fa574'][index])) < 0.01,
    'A full vertical turn returns to the starting orientation');
  await reference.click();
  await settle();
  await drag('right', 0, 180);
  await drag('right', 180, 0);
  const afterTilt = await snapshot();
  assert.ok(Math.abs(afterTilt.centers['#4fa574'][1] - afterTilt.viewportCenter[1]) < 0.01,
    'Horizontal rotation uses the screen vertical axis even after a vertical tilt');
  await reference.click();
  await settle();
  await drag('right', 180, 0);
  await drag('right', 0, 180);
  const afterTurn = await snapshot();
  assert.ok(Math.abs(afterTurn.centers['#4fa574'][0] - afterTurn.viewportCenter[0]) < 0.01,
    'Vertical rotation uses the screen horizontal axis after a horizontal turn');
  // Rotate around a camera under the cursor at a nonzero depth, away from the screen center.
  await reference.click();
  await settle();
  await drag('right', 180, 0);
  const beforeCursorOrbit = await snapshot();
  await drag('right', 80, 40, beforeCursorOrbit.centers['#4fa574']);
  const cursorOrbit = await snapshot();
  assert.ok(Math.hypot(...cursorOrbit.centers['#4fa574'].map((value, index) => value - beforeCursorOrbit.centers['#4fa574'][index])) < 2,
    'The point under the cursor stays anchored while orbiting');
  assert.ok(Math.hypot(...cursorOrbit.centers['#5f8ed6'].map((value, index) => value - beforeCursorOrbit.centers['#5f8ed6'][index])) > 5,
    'Other cameras rotate around the cursor point');
  await reference.click();
  await settle();
  await page.screenshot({ path: '/artifacts/mccs-3d-mouse-controls.png', fullPage: true });
  // Real touch input must rotate the scene and release capture on lift or cancellation.
  const touchSession = await page.context().newCDPSession(page);
  await touchSession.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 2 });
  const touchDrag = async (dx, dy, finish = 'touchEnd') => {
    const bounds = await scene.boundingBox();
    const x = bounds.x + bounds.width / 2, y = bounds.y + bounds.height / 2;
    await touchSession.send('Input.dispatchTouchEvent', {
      type: 'touchStart', touchPoints: [{ x, y, id: 1 }],
    });
    assert.ok(await scene.evaluate((canvas) => canvas.classList.contains('rotate')),
      'Touch contact starts rotation');
    for (let step = 1; step <= 8; step++) {
      await touchSession.send('Input.dispatchTouchEvent', {
        type: 'touchMove', touchPoints: [{ x: x + dx * step / 8, y: y + dy * step / 8, id: 1 }],
      });
    }
    await touchSession.send('Input.dispatchTouchEvent', { type: finish, touchPoints: [] });
    await settle();
    assert.equal(await scene.evaluate((canvas) => canvas.classList.contains('rotate')), false,
      'Lifting or cancelling a touch releases rotation');
  };
  const scrollBeforeTouch = await page.evaluate(() => window.scrollY);
  const beforeTouch = await snapshot();
  await touchDrag(90, 0);
  const touchHorizontal = await snapshot();
  assert.notEqual(touchHorizontal.image, beforeTouch.image, 'One-finger horizontal drag rotates the scene');
  assert.deepEqual(touchHorizontal.centers['#5f8ed6'], touchHorizontal.viewportCenter,
    'Touch rotation keeps the point under the finger anchored');
  await reference.click();
  await settle();
  await touchDrag(0, 90, 'touchCancel');
  const touchVertical = await snapshot();
  assert.notEqual(touchVertical.image, beforeTouch.image, 'One-finger vertical drag rotates the scene');
  await touchDrag(70, 35);
  assert.notEqual((await snapshot()).image, touchVertical.image, 'A new touch works after cancellation');
  assert.equal(await page.evaluate(() => window.scrollY), scrollBeforeTouch, 'Scene gestures do not scroll the page');
  await page.screenshot({ path: '/artifacts/mccs-3d-touch-controls.png', fullPage: true });
  await touchSession.send('Emulation.setTouchEmulationEnabled', { enabled: false });
  await touchSession.detach();
  await page.getByRole('button', { name: 'Close 3D view', exact: true }).click();
  await navigate('Record');
  const frameButton = page.getByRole('button', { name: 'Record frame', exact: true });
  const waitForRecordActions = () => page.waitForFunction(() =>
    document.querySelector('.record-frame-button')?.disabled === false &&
    document.querySelector('.record-button.capture-button')?.disabled === false);
  const assertThemeActions = async (theme) => {
    await waitForRecordActions();
    const bag = page.getByRole('button', { name: 'Start ROS bag', exact: true });
    const style = await visualStyle(frameButton);
    assert.equal(style.backgroundColor, theme === 'dark' ? 'rgb(74, 80, 86)' : 'rgb(49, 85, 66)');
    assert.deepEqual(await visualStyle(bag), style);
    const accent = await bag.locator('.button-record-dot').evaluate((dot) => getComputedStyle(dot).backgroundColor);
    assert.equal(accent, 'rgb(245, 139, 129)');
    assert.equal(await frameButton.locator('svg').evaluate((icon) => getComputedStyle(icon).color), accent);
    await navigate('Multi Camera Calibration');
    await page.getByLabel('Capture delay (seconds)', { exact: true }).fill('10');
    await page.waitForFunction(() => {
      const buttons = [...document.querySelectorAll('.calibration-start-button')];
      return buttons.length === 2 && buttons.every((button) => !button.disabled);
    });
    for (const action of ['Record and Calibrate', 'Quick validation']) {
      const button = page.getByRole('button', { name: action, exact: true });
      assert.ok(await button.isEnabled());
      assert.deepEqual(await visualStyle(button), style);
      assert.equal(await button.locator('svg').evaluate((icon) => getComputedStyle(icon).color), accent);
    }
    await page.screenshot({ path: `/artifacts/mccs-calibration-actions-${theme}.png`, fullPage: true });
    await navigate('Record');
    await waitForRecordActions();
  };
  await assertThemeActions('dark');
  await page.screenshot({ path: '/artifacts/mccs-record-actions-dark.png', fullPage: true });
  await page.getByRole('button', { name: 'Switch to light mode', exact: true }).click();
  await assertThemeActions('light');
  await page.screenshot({ path: '/artifacts/mccs-record-actions-light.png', fullPage: true });
  assert.deepEqual(errors, []);
  console.log('PASS: optional validation, computed calibration clipboard/3D refresh, 3-second workstation usage; individual HD camera views, fullscreen zoom, clipboard fallbacks, camera controls/countdown, 3D orbit and action themes');
} finally {
  clearTimeout(captureTimer);
  await browser.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
