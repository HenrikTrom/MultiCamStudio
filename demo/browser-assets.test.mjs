// Run with Playwright/Chrome and the actual demo build at MCCS_TEST_DIST.
// Unlike browser.test.mjs, this decodes every bundled clip without substituting fixtures.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';

const dist = resolve(process.env.MCCS_TEST_DIST || '/app-dist');
const config = JSON.parse(await readFile(new URL('./config.json', import.meta.url), 'utf8'));
const prefix = '/MultiCamStudio/';
let fault;
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  if (!path.startsWith(prefix)) return response.writeHead(404).end();
  const relative = path.slice(prefix.length) || 'index.html';
  const file = resolve(dist, relative);
  if (!file.startsWith(dist + sep)) return response.writeHead(404).end();
  if (relative === fault?.path && fault.status) return response.writeHead(fault.status).end();
  try {
    const contents = relative === fault?.path ? Buffer.from('invalid MP4 data') : await readFile(file);
    const headers = { 'Content-Type': { '.js': 'text/javascript', '.css': 'text/css',
      '.svg': 'image/svg+xml', '.mp4': 'video/mp4', '.json': 'application/json' }[extname(file)] || 'text/html',
      'Accept-Ranges': 'bytes', 'Cache-Control': 'no-store' };
    const range = request.headers.range?.match(/^bytes=(\d+)-(\d*)$/);
    if (range) {
      const start = Number(range[1]);
      const end = range[2] ? Math.min(Number(range[2]), contents.length - 1) : contents.length - 1;
      if (start > end) return response.writeHead(416, { 'Content-Range': `bytes */${contents.length}` }).end();
      response.writeHead(206, { ...headers, 'Content-Range': `bytes ${start}-${end}/${contents.length}`,
        'Content-Length': end - start + 1 }).end(contents.subarray(start, end + 1));
    } else response.writeHead(200, { ...headers, 'Content-Length': contents.length })
      .end(request.method === 'HEAD' ? undefined : contents);
  } catch { response.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const errors = [];
  const newPage = async () => {
    const page = await browser.newPage({ viewport: { width: 1536, height: 1100 } });
    page.on('pageerror', (error) => errors.push(error.message));
    return page;
  };
  let page = await newPage();
  const url = `http://127.0.0.1:${server.address().port}${prefix}`;
  const playing = (count) => page.waitForFunction((count) =>
    [...document.querySelectorAll('.camera-frame video')].filter((video) =>
      !video.error && !video.paused && video.readyState >= 2 && video.videoWidth > 0 && video.currentTime > 0.1
    ).length === count, count);
  await page.goto(url);
  // The headless software renderer need not run five full-resolution shaders.
  await page.locator('.focus-toggle input').uncheck();
  await playing(config.cameras.length);
  assert.ok(await page.locator('video').evaluateAll((videos) => videos.every((video) => video.loop)),
    'Native looping stays enabled if the shared timer is throttled');
  // Reproduce an end-of-clip stall: the first camera has a final frame but no
  // future data. Recovery must rewind before waiting for it to buffer again.
  await page.evaluate(() => {
    const video = document.querySelector('.camera-frame video');
    const readiness = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'readyState').get;
    Object.defineProperty(video, 'readyState', { configurable: true,
      get() { return this.currentTime >= this.duration - 0.01 ? 2 : readiness.call(this); } });
    Object.defineProperty(video, 'ended', { configurable: true,
      get() { return this.currentTime >= this.duration - 0.01; } });
    video.loop = false;
    video.currentTime = video.duration;
    video.dispatchEvent(new Event('ended'));
  });
  await page.waitForFunction(() => [...document.querySelectorAll('.camera-frame video')].every((video) =>
    !video.paused && !video.ended && video.currentTime < 1 && video.readyState >= 3));
  await page.evaluate(() => {
    const video = document.querySelector('.camera-frame video');
    delete video.readyState;
    delete video.ended;
    video.loop = true;
    // Some browsers report only the current frame throughout the last frame's
    // display interval, even though all bytes through the end are buffered.
    const readiness = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'readyState').get;
    Object.defineProperty(video, 'readyState', { configurable: true,
      get() { return this.currentTime >= this.duration - 0.5 ? 2 : readiness.call(this); } });
  });
  await page.waitForFunction(() => [...document.querySelectorAll('.camera-histogram canvas')].every((canvas) =>
    canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
      .some((value, index) => index % 4 !== 3 && value > 80)));
  const playback = await page.evaluate(async () => {
    const videos = [...document.querySelectorAll('.camera-frame video')];
    const duration = Math.min(...videos.map((video) => video.duration));
    const deadline = performance.now() + (duration * 3 + 1) * 1000;
    let last = videos[0].currentTime, loops = 0, maxDrift = 0;
    while (performance.now() < deadline) {
      const times = videos.map((video) => video.currentTime);
      if (times[0] < last - 0.5) loops++;
      maxDrift = Math.max(maxDrift, Math.max(...times) - Math.min(...times));
      last = times[0];
      await new Promise((done) => setTimeout(done, 50));
    }
    return { loops, maxDrift, playing: videos.every((video) => !video.paused && !video.ended) };
  });
  assert.ok(playback.loops >= 3, `The actual clips keep looping: ${playback.loops} loops`);
  assert.ok(playback.playing, 'All videos keep playing after repeated loops');
  assert.ok(playback.maxDrift < 0.25, `Actual clip drift: ${playback.maxDrift}s`);
  assert.equal(await page.getByText(/Add the MP4|Cannot decode demo video/).count(), 0);
  console.log(`PASS: all ${config.cameras.length} bundled MP4s recover from an ended-frame stall, populate histograms, and loop ${playback.loops} times (max drift ${playback.maxDrift.toFixed(3)}s)`);

  for (const [index, status, message] of [[1, null, /Cannot decode demo video:/],
    [2, 404, /Add the MP4 to demo\/data/], [3, 503, /HTTP 503/]]) {
    // Use a fresh context so Chrome cannot reuse an already decoded media file.
    await page.close();
    fault = { path: config.cameras[index].video, status };
    page = await newPage();
    await page.goto(url);
    await page.locator('.focus-toggle input').uncheck();
    const tile = page.locator(`[data-camera-id="${config.cameras[index].serial}"]`);
    await tile.getByText(message).first().waitFor({ timeout: 5000 }).catch(async (error) => {
      throw new Error(`${error.message}\nCamera status: ${await tile.innerText()}`);
    });
    if (status !== 404) assert.equal(await tile.getByText(/Add the MP4/).count(), 0);
    await playing(config.cameras.length - 1);
    console.log(`PASS: ${status || 'unsupported media'} reports the actual cause; other previews keep playing`);
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
