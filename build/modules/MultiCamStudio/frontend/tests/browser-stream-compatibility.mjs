// Run with Playwright/Chrome and the normal frontend build at MCCS_TEST_DIST.
// Exercises real decoding with synthetic MCCS records; no ROS or cameras needed.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';

const dist = resolve(process.env.MCCS_TEST_DIST || '/app-dist');
let records = [];
const camera = { id: '1', name: 'Camera 1', stream: '/api/cameras/1/stream',
  codec: 'avc1.42001e', width: 320, height: 240, fps: 15, topic: '/test/image_raw',
  online: true, ready: true, preview_active: true, input_fps: 15, stream_fps: 15,
  publisher_count: 1, error: '', image_error: '' };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const json = (value) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  if (path === '/api/cameras') return json({ cameras: [camera] });
  if (path === '/local-api/camera-stream/status') return json({ streaming: true,
    busy: false, service: '/test/cameras', rosDomainId: '97', logs: [] });
  if (path === '/local-api/recorder/status') return json({ recording: false });
  if (path === camera.stream) {
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
    response.flushHeaders();
    let index = 0;
    // Leave time to verify the raw video is visible before any frame arrives.
    const start = setTimeout(() => {
      const timer = setInterval(() => {
        if (index < records.length) response.write(records[index++]);
      }, 100);
      response.on('close', () => clearInterval(timer));
    }, 1000);
    response.on('close', () => clearTimeout(start));
    return;
  }
  try {
    if (path === '/standalone' && process.env.MCCS_TEST_STREAMER) {
      const source = await readFile(process.env.MCCS_TEST_STREAMER, 'utf8');
      return response.writeHead(200, { 'Content-Type': 'text/html' })
        .end(source.match(/R"HTML\(([\s\S]*?)\)HTML"/)[1]);
    }
    const file = resolve(dist, '.' + (path === '/' ? '/index.html' : path));
    if (!file.startsWith(dist + sep)) return response.writeHead(404).end();
    const contents = await readFile(file);
    response.writeHead(200, { 'Content-Type': { '.js': 'text/javascript', '.css': 'text/css',
      '.svg': 'image/svg+xml' }[extname(file)] || 'text/html' }).end(contents);
  } catch { response.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, '127.0.0.1', done));
const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader'] });
try {
  const encoder = await browser.newPage();
  // Chrome can encode a real fragmented H.264 MP4 without an FFmpeg dependency.
  const encoded = Buffer.from(await encoder.evaluate(async () => {
    const canvas = document.createElement('canvas');
    canvas.width = 320; canvas.height = 240;
    const context = canvas.getContext('2d');
    const stream = canvas.captureStream(15);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/mp4;codecs=avc1.42001E',
      videoKeyFrameIntervalDuration: 500 });
    const chunks = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const completed = new Promise((done) => { recorder.onstop = done; });
    const draw = () => {
      context.fillStyle = '#315542'; context.fillRect(0, 0, 320, 240);
      context.fillStyle = '#f58b81'; context.fillRect(50, 40, 100, 100);
    };
    draw();
    const timer = setInterval(draw, 1000 / 15);
    recorder.start(100);
    await new Promise((done) => setTimeout(done, 3000));
    recorder.stop(); await completed;
    clearInterval(timer); stream.getTracks().forEach((track) => track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  }));
  await encoder.close();
  // Separate initialization and media fragments, then add the MCCS wire headers.
  const boundaries = [];
  for (let offset = 0; offset < encoded.length;) {
    const size = encoded.readUInt32BE(offset);
    assert.ok(size >= 8 && offset + size <= encoded.length, 'Valid MP4 box');
    if (encoded.toString('ascii', offset + 4, offset + 8) === 'moof') boundaries.push(offset);
    offset += size;
  }
  assert.ok(boundaries.length > 1, 'Fixture has multiple MP4 fragments');
  const segments = [encoded.subarray(0, boundaries[0]), ...boundaries.map((start, index) =>
    encoded.subarray(start, boundaries[index + 1] || encoded.length))];
  records = segments.map((segment, index) => {
    const header = Buffer.alloc(13);
    header[0] = index === 0 ? 1 : 2;
    header.writeUInt32BE(segment.length, 1);
    header.writeBigUInt64BE(BigInt(index * 100000), 5);
    return Buffer.concat([header, segment]);
  });

  const variants = ['standard', 'managed-only', 'managed-codec'];
  for (const standalone of process.env.MCCS_TEST_STREAMER ? [false, true] : [false]) {
    for (const variant of variants) {
      const context = await browser.newContext({ viewport: { width: 1024, height: 1366 }, hasTouch: true });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.addInitScript(({ variant }) => {
        const NativeMediaSource = window.MediaSource;
        window.__sources = [];
        class ManagedSource extends NativeMediaSource {
          streaming = false;
          constructor() {
            super();
            window.__sources.push('managed');
            // Demand arrives after the fixture has all been received, so only
            // the startstreaming handler can release the queued fragments.
            this.addEventListener('sourceopen', () => setTimeout(() => {
              const video = document.querySelector('video');
              if (!video.disableRemotePlayback) throw new Error('ManagedMediaSource requires remote playback disabled');
              this.streaming = true;
              this.dispatchEvent(new Event('startstreaming'));
            }, 2500));
          }
          addSourceBuffer(mime) {
            const buffer = super.addSourceBuffer(mime);
            const append = buffer.appendBuffer.bind(buffer);
            buffer.appendBuffer = (data) => {
              if (!this.streaming) throw new Error('Appended before startstreaming');
              append(data);
            };
            return buffer;
          }
        }
        window.ManagedMediaSource = ManagedSource;
        window.MediaSource = variant === 'managed-only' ? undefined : class extends NativeMediaSource {
          static isTypeSupported(mime) { return variant !== 'managed-codec' && NativeMediaSource.isTypeSupported(mime); }
          constructor() { super(); window.__sources.push('standard'); }
        };
        // Reproduce the hidden-video autoplay failure even in headless Chrome.
        const play = HTMLMediaElement.prototype.play;
        HTMLMediaElement.prototype.play = function () {
          if (getComputedStyle(this).visibility === 'hidden') {
            return Promise.reject(new DOMException('Hidden video', 'NotAllowedError'));
          }
          return play.call(this);
        };
      }, { variant });
      await page.goto(`http://127.0.0.1:${server.address().port}/${standalone ? 'standalone' : ''}`);
      await page.locator('video').waitFor({ state: 'visible' });
      assert.equal(await page.locator('.focus-canvas.active, .focus-ready').count(), 0,
        'Focus overlay waits for a decoded frame');
      await page.waitForFunction(() => {
        const video = document.querySelector('video');
        return video && !video.paused && video.readyState >= 2 && video.currentTime > 0.1;
      });
      await page.waitForFunction(() => document.querySelector('.focus-canvas.active, .focus-ready'));
      assert.equal(await page.locator('video').evaluate((video) => getComputedStyle(video).visibility), 'visible');
      assert.deepEqual(await page.evaluate(() => window.__sources), [variant === 'standard' ? 'standard' : 'managed']);
      if (!standalone) {
        await page.waitForFunction(() => {
          const canvas = document.querySelector('.camera-histogram canvas');
          const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
          return pixels.some((value, index) => index % 4 !== 3 && value > 80);
        });
        await page.locator('.focus-toggle input').uncheck();
        assert.equal(await page.locator('.focus-canvas.active').count(), 0);
        assert.equal(await page.locator('video').evaluate((video) => video.paused), false);
        await page.locator('.focus-toggle input').check();
        await page.locator('.focus-canvas.active').waitFor();
      }
      assert.deepEqual(errors, []);
      console.log(`PASS: ${standalone ? 'standalone' : 'React'} ${variant}: visible video, decoded frames, focus overlay${standalone ? '' : ', populated histogram, focus toggle'}`);
      await context.close();
    }
  }
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
