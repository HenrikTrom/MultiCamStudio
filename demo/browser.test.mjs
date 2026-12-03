// Run in the repository's Playwright image, with demo/dist at /app-dist.
// Fixtures are generated in memory; no real cameras or demo assets are changed.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';

const dist = resolve(process.env.MCCS_TEST_DIST || '/app-dist');
const prefix = '/MultiCamStudio/';
const requests = [];
const config = JSON.parse(await readFile(new URL('./config.json', import.meta.url), 'utf8'));
const serials = config.cameras.map((camera) => camera.serial);
const videoPaths = new Set(config.cameras.map((camera) => camera.video));
let fixtures = false;
let videoBytes;
let imageBytes;
const calibration = { image_width: 320, image_height: 240, main_cam_serial: serials[0],
  CAMERAS: serials.map((SerialNumber, index) => ({ SerialNumber,
    Intrinsic: [300, 0, 160, 0, 300, 120, 0, 0, 1],
    Extrinsic: [1, 0, 0, -index * 250, 0, 1, 0, index * 100, 0, 0, 1, 0, 0, 0, 0, 1],
  })) };
const server = createServer(async (request, response) => {
  requests.push({ method: request.method, path: request.url });
  const path = new URL(request.url, 'http://localhost').pathname;
  if (!path.startsWith(prefix)) { response.writeHead(404).end(); return; }
  const relative = path.slice(prefix.length) || 'index.html';
  const file = resolve(dist, relative);
  if (!file.startsWith(dist + sep)) { response.writeHead(404).end(); return; }
  try {
    let contents;
    if (!fixtures && relative.startsWith('data/')) { response.writeHead(404).end(); return; }
    if (fixtures && videoPaths.has(relative)) contents = videoBytes;
    else if (fixtures && relative === config.boardImage) contents = imageBytes;
    else if (fixtures && relative === config.calibration) contents = Buffer.from(JSON.stringify(calibration));
    else contents = await readFile(file);
    const type = { '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml',
      '.json': 'application/json', '.mp4': 'video/mp4', '.png': 'image/png', '.jpg': 'image/jpeg', '.gif': 'image/gif' }[extname(file)] || 'text/html';
    const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    const headers = { 'Content-Type': type, 'Accept-Ranges': 'bytes' };
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), contents.length - 1) : contents.length - 1;
      response.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${contents.length}`,
        'Content-Length': end - start + 1 }).end(contents.subarray(start, end + 1));
    } else response.writeHead(200, { ...headers, 'Content-Length': contents.length })
      .end(request.method === 'HEAD' ? undefined : contents);
  } catch { response.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome',
  args: ['--no-sandbox', '--enable-webgl', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const page = await browser.newPage({ viewport: { width: 1536, height: 1100 } });
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  // Encode a real H.264 MP4 in Chrome, avoiding a dependency on FFmpeg.
  const generated = await page.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 240;
    const ctx = canvas.getContext('2d');
    const stream = canvas.captureStream(15);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/mp4;codecs=avc1.42001E' });
    const chunks = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const completed = new Promise((done) => { recorder.onstop = done; });
    let frame = 0;
    const draw = () => {
      ctx.fillStyle = '#315542'; ctx.fillRect(0, 0, 320, 240);
      ctx.fillStyle = '#f58b81'; ctx.fillRect((frame++ * 3) % 280, 40, 40, 100);
    };
    draw();
    const timer = setInterval(draw, 1000 / 15);
    recorder.start();
    await new Promise((done) => setTimeout(done, 2600));
    recorder.stop(); await completed;
    clearInterval(timer); stream.getTracks().forEach((track) => track.stop());
    const bytes = new Uint8Array(await new Blob(chunks).arrayBuffer());
    return { video: Array.from(bytes), image: canvas.toDataURL('image/png').split(',')[1] };
  });
  videoBytes = Buffer.from(generated.video);
  imageBytes = Buffer.from(generated.image, 'base64');
  const url = `http://127.0.0.1:${server.address().port}${prefix}`;
  const navigate = async (name) => {
    await page.getByRole('button', { name, exact: true }).click();
    await page.getByRole('status', { name: 'Demo mode', exact: true }).waitFor({ state: 'visible' });
  };

  await page.goto(url);
  await page.getByRole('status', { name: 'Demo mode', exact: true }).waitFor({ state: 'visible' });
  await page.getByText(/Demo video unavailable:/).first().waitFor();
  await navigate('Multi Camera Calibration');
  await page.getByText('Add the calibrated board image configured in demo/config.json.').waitFor();
  assert.ok(await page.getByRole('button', { name: '3D view', exact: true }).isDisabled());

  fixtures = true;
  await page.reload();
  await page.waitForFunction(() => {
    const videos = [...document.querySelectorAll('.camera-frame video')];
    return videos.length === 5 && videos.every((video) => !video.paused && video.currentTime > 0.1);
  });
  // Observe several loops, including coordinated startup after missing assets.
  const playback = await page.evaluate(async () => {
    let maxDrift = 0; let looped = false; let last = 0;
    for (let count = 0; count < 70; count++) {
      const times = [...document.querySelectorAll('.camera-frame video')].map((video) => video.currentTime);
      maxDrift = Math.max(maxDrift, Math.max(...times) - Math.min(...times));
      if (times[0] < last - 0.5) looped = true;
      last = times[0];
      await new Promise((done) => setTimeout(done, 50));
    }
    return { maxDrift, looped };
  });
  assert.ok(playback.maxDrift < 0.16, `Video drift: ${playback.maxDrift}`);
  assert.ok(playback.looped, 'Videos loop together');
  await page.getByRole('button', { name: 'Stop stream', exact: true }).click();
  await page.getByRole('button', { name: 'Start stream', exact: true }).waitFor();
  assert.ok(await page.locator('video').evaluateAll((videos) => videos.every((video) => video.paused)));
  await page.getByRole('button', { name: 'Start stream', exact: true }).click();
  await page.waitForFunction(() => [...document.querySelectorAll('video')].every((video) => !video.paused));
  await page.getByRole('button', { name: 'Enlarge Camera 1', exact: true }).click();
  assert.equal(await page.locator('.camera-frame.expanded').count(), 1);
  await page.keyboard.press('Escape');
  await page.screenshot({ path: '/artifacts/demo-streamer.png', fullPage: true });

  await navigate('Record');
  for (const name of ['Record frame', 'Start ROS bag']) {
    assert.ok(await page.getByRole('button', { name, exact: true }).isDisabled());
    await page.getByRole('button', { name, exact: true }).evaluate((button) => { button.disabled = false; button.click(); button.disabled = true; });
  }
  await navigate('Multi Camera Calibration');
  for (const name of ['Record and Calibrate', 'Quick validation']) {
    assert.ok(await page.getByRole('button', { name, exact: true }).isDisabled());
    await page.getByRole('button', { name, exact: true }).evaluate((button) => { button.disabled = false; button.click(); button.disabled = true; });
  }
  await page.waitForFunction(() => document.querySelector('.calibration-result')?.naturalWidth > 0);
  const heatmaps = page.getByRole('region', { name: 'Corner coverage heatmaps' });
  await heatmaps.waitFor();
  assert.equal(await heatmaps.locator('.calibration-heatmap').count(), config.cameras.length);
  await page.waitForFunction(() => [...document.querySelectorAll('.calibration-heatmap img')].every((image) => image.naturalWidth > 0));
  assert.ok(await heatmaps.locator('img').evaluateAll((images) => images.every((image) => new URL(image.src).pathname.endsWith('.svg'))));
  const svgPreview = await browser.newPage();
  // A standalone SVG tab requests Chrome's default favicon at the origin root.
  // Keep this browser-generated request separate from application URL checks.
  await svgPreview.route('**/favicon.ico', (route) => route.fulfill({ status: 204 }));
  await svgPreview.goto(new URL(await heatmaps.locator('img').first().getAttribute('src'), page.url()).href);
  assert.equal(await svgPreview.evaluate(() => document.contentType), 'image/svg+xml');
  assert.match(await svgPreview.locator('svg text').first().evaluate((element) => getComputedStyle(element).fontFamily), /Inter.*system-ui/);
  assert.equal(await svgPreview.locator('svg image').count(), 0, 'Heatmap is vector artwork');
  await svgPreview.getByText('Inner', { exact: true }).waitFor();
  await svgPreview.getByText('Outer', { exact: true }).waitFor();
  assert.ok(await svgPreview.evaluate(() => {
    const bounds = document.documentElement.viewBox.baseVal;
    return [...document.querySelectorAll('svg text')].every((element) => {
      const box = element.getBBox();
      return box.x >= 0 && box.y >= 0 && box.x + box.width <= bounds.width && box.y + box.height <= bounds.height;
    });
  }), 'SVG labels fit inside the image');
  await svgPreview.close();
  assert.match(await heatmaps.innerText(), /Inner: central image area\. Outer: the 10% border band/);
  await heatmaps.getByRole('button', { name: `Enlarge corner coverage for camera ${serials[0]}` }).click();
  await page.getByRole('button', { name: `Close corner coverage for camera ${serials[0]}` }).waitFor();
  await page.screenshot({ path: '/artifacts/demo-heatmap-svg.png' });
  await page.keyboard.press('Escape');
  await page.getByRole('button', { name: `Close corner coverage for camera ${serials[0]}` }).waitFor({ state: 'hidden' });
  await page.screenshot({ path: '/artifacts/demo-calibration-heatmaps.png', fullPage: true });
  await page.getByRole('button', { name: '3D view', exact: true }).click();
  await page.locator('.calibration-3d-canvas').waitFor();
  assert.equal(await page.locator('.camera-reference-tabs button').count(), 5);
  const reference = page.getByRole('button', { name: serials[1], exact: true });
  await reference.click();
  await page.waitForTimeout(2200);
  assert.equal(await reference.getAttribute('aria-pressed'), 'true');
  const canvas = await page.locator('.calibration-3d-canvas').boundingBox();
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2);
  await page.mouse.down({ button: 'right' });
  await page.mouse.move(canvas.x + canvas.width / 2 + 80, canvas.y + canvas.height / 2 + 40, { steps: 10 });
  await page.mouse.up({ button: 'right' });
  await page.screenshot({ path: '/artifacts/demo-3d.png', fullPage: true });
  await page.getByRole('button', { name: 'Close 3D view', exact: true }).click();
  await page.getByRole('button', { name: 'Switch to light mode', exact: true }).click();
  await page.screenshot({ path: '/artifacts/demo-calibration-light.png', fullPage: true });
  await navigate('Settings');
  await page.getByText('Prerecorded demo configuration. Recording and calibration are disabled.').waitFor();
  assert.deepEqual(errors, []);
  assert.ok(requests.every((request) => ['GET', 'HEAD'].includes(request.method)));
  assert.ok(requests.every((request) => request.path.startsWith(prefix)),
    `Every network URL respects the project subpath: ${JSON.stringify(requests.filter((request) => !request.path.startsWith(prefix)))}`);
  assert.ok(!requests.some((request) => /\/(local-api|api)\//.test(request.path)), 'No backend API calls reach the network');
  console.log(`PASS: static demo under project subpath; five H.264 videos loop in sync (max drift ${playback.maxDrift.toFixed(3)}s); start/stop; disabled actions; board image; 3D viewer; themes; missing assets; no backend requests`);
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
