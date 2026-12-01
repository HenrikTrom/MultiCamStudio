// Run with Playwright/Chrome and the normal frontend build at MCCS_TEST_DIST.
// Exercises real decoding with synthetic MCCS records; no ROS or cameras needed.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { chromium } from 'playwright';

const dist = resolve(process.env.MCCS_TEST_DIST || '/app-dist');
let records = [], detailRecords = [];
let histogramTimeoutSeconds = 3;
const streamRequests = [], roiUpdates = [];
const camera = { id: '1', name: 'Camera 1', stream: '/api/cameras/1/stream',
  codec: 'avc1.420028', width: 320, height: 240, fps: 15, topic: '/test/image_raw',
  online: true, ready: true, preview_active: true, input_fps: 15, stream_fps: 15,
  publisher_count: 1, error: '', image_error: '' };
const server = createServer(async (request, response) => {
  const path = new URL(request.url, 'http://localhost').pathname;
  const json = (value) => response.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(value));
  if (path === '/api/cameras') return json({ cameras: [camera], offline_timeout_seconds: histogramTimeoutSeconds });
  if (path === '/local-api/camera-stream/status') return json({ streaming: true,
    busy: false, service: '/test/cameras', rosDomainId: '97', logs: [] });
  if (path === '/local-api/recorder/status') return json({ recording: false });
  if (path === '/api/cameras/1/roi' && request.method === 'POST') {
    roiUpdates.push(new URL(request.url, 'http://localhost').searchParams);
    return json({ updated: true });
  }
  if (path === camera.stream) {
    streamRequests.push(request.url);
    response.writeHead(200, { 'Content-Type': 'application/octet-stream', 'Cache-Control': 'no-store' });
    response.flushHeaders();
    let index = 0;
    const selected = new URL(request.url, "http://localhost").searchParams.get("view") === "detail" ? detailRecords : records;
    // Leave time to verify the raw video is visible before any frame arrives.
    const start = setTimeout(() => {
      const timer = setInterval(() => {
        if (index < selected.length) response.write(selected[index++]);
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
  const encode = async (width, height) => Buffer.from(await encoder.evaluate(async ({ width, height }) => {
    const canvas = document.createElement('canvas');
    // Deliberately larger than the grid budget: peaking must downsample before
    // uploading this decoded frame, even if a legacy/demo source sends Full HD.
    canvas.width = width; canvas.height = height;
    const context = canvas.getContext('2d');
    const stream = canvas.captureStream(15);
    const recorder = new MediaRecorder(stream, { mimeType: 'video/mp4;codecs=avc1.420028',
      videoKeyFrameIntervalDuration: 500 });
    const chunks = [];
    recorder.ondataavailable = (event) => chunks.push(event.data);
    const completed = new Promise((done) => { recorder.onstop = done; });
    const draw = () => {
      context.fillStyle = '#315542'; context.fillRect(0, 0, canvas.width, canvas.height);
      context.fillStyle = '#f58b81'; context.fillRect(50, 40, 100, 100);
    };
    draw();
    const timer = setInterval(draw, 1000 / 15);
    recorder.start(100);
    await new Promise((done) => setTimeout(done, 3000));
    recorder.stop(); await completed;
    clearInterval(timer); stream.getTracks().forEach((track) => track.stop());
    return Array.from(new Uint8Array(await new Blob(chunks).arrayBuffer()));
  }, { width, height }));
  const [encoded, detailEncoded] = await Promise.all([encode(1920, 1080), encode(1920, 1080)]);
  await encoder.close();
  // Separate initialization and media fragments, then add the MCCS wire headers.
  const framed = (encoded) => {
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
    return segments.map((segment, index) => {
      const header = Buffer.alloc(13);
      header[0] = index === 0 ? 1 : 2;
      header.writeUInt32BE(segment.length, 1);
      header.writeBigUInt64BE(BigInt(index * 100000), 5);
      return Buffer.concat([header, segment]);
    });
  };
  records = framed(encoded);
  detailRecords = framed(detailEncoded);

  const variants = ['standard', 'managed-only', 'managed-codec', 'no-frame-callback'];
  for (const standalone of process.env.MCCS_TEST_STREAMER ? [false, true] : [false]) {
    for (const variant of variants) {
      histogramTimeoutSeconds = variant === 'standard' ? 4 : 3;
      const context = await browser.newContext({ viewport: { width: 1024, height: 1366 }, hasTouch: true });
      const page = await context.newPage();
      const errors = [];
      page.on('pageerror', (error) => errors.push(error.message));
      await page.addInitScript(({ variant }) => {
        window.__focusUploads = [];
        window.__histogramReads = [];
        const read = CanvasRenderingContext2D.prototype.getImageData;
        const draw = CanvasRenderingContext2D.prototype.drawImage;
        CanvasRenderingContext2D.prototype.drawImage = function (source, ...args) {
          if (source instanceof HTMLVideoElement) this.canvas.__videoSample = true;
          return draw.call(this, source, ...args);
        };
        CanvasRenderingContext2D.prototype.getImageData = function (...args) {
          if (this.canvas.__videoSample) {
            window.__histogramReads.push({ width: this.canvas.width, height: this.canvas.height });
            if (window.__histogramReads.length > 100) window.__histogramReads.shift();
          }
          return read.apply(this, args);
        };
        const upload = WebGL2RenderingContext.prototype.texImage2D;
        WebGL2RenderingContext.prototype.texImage2D = function (...args) {
          if (this.canvas.classList.contains('focus-canvas')) {
            const source = args.at(-1);
            window.__focusUploads.push({ width: source.videoWidth || source.width,
              height: source.videoHeight || source.height,
              source: source instanceof HTMLVideoElement ? 'video' : 'canvas' });
            if (window.__focusUploads.length > 100) window.__focusUploads.shift();
          }
          return upload.apply(this, args);
        };
        if (variant === 'no-frame-callback') {
          HTMLVideoElement.prototype.requestVideoFrameCallback = undefined;
          HTMLVideoElement.prototype.cancelVideoFrameCallback = undefined;
        }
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
      assert.deepEqual(await page.evaluate(() => window.__sources), [variant === 'standard' || variant === 'no-frame-callback' ? 'standard' : 'managed']);
      if (!standalone) {
        await page.waitForFunction(() => window.__histogramReads.length > 0);
        assert.ok(await page.evaluate(() => window.__histogramReads.every(({ width, height }) =>
          width <= 160 && height <= 120 && width / height === 16 / 9)),
        'Histogram reads an aspect-preserving resized sample, well below Full HD');
        assert.deepEqual(await page.locator('.focus-canvas').evaluate((canvas) => [canvas.width, canvas.height]),
          [1280, 720], 'Grid peaking runs at HD despite a Full-HD decoded input');
        assert.deepEqual(await page.evaluate(() => window.__focusUploads.at(-1)),
          { width: 1280, height: 720, source: 'canvas' }, 'Downsample before the focus shader texture upload');
        assert.equal(await page.locator('.focus-canvas').evaluate((canvas) => getComputedStyle(canvas).objectFit), 'contain');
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
        // Freeze decoded frames while metadata still reports the camera online.
        // Prevent SourceBuffer updates from automatically restarting playback.
        await page.locator('video').evaluate((video) => {
          video.play = () => Promise.resolve();
          video.pause();
        });
        await page.waitForTimeout(histogramTimeoutSeconds * 1000 - 750);
        const hasHistogram = () => {
          const canvas = document.querySelector('.camera-histogram canvas');
          return canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data
            .some((value, index) => index % 4 !== 3 && value > 80);
        };
        const histogramIsFlat = () => {
          const canvas = document.querySelector('.camera-histogram canvas');
          const pixels = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
          for (let index = 0; index < pixels.length; index += 4) {
            if (pixels[index] !== 17 || pixels[index + 1] !== 24 ||
                pixels[index + 2] !== 20 || pixels[index + 3] !== 255) return false;
          }
          return true;
        };
        assert.ok(await page.evaluate(hasHistogram), 'Keep the histogram until the configured timeout, including gaps above two seconds');
        await page.waitForFunction(histogramIsFlat, undefined, { timeout: 2000 });
        assert.ok(await page.locator('video').evaluate((video) => video.readyState >= 2),
          'A retained decoded frame must not keep the histogram populated');
        await page.locator('video').evaluate(async (video) => {
          delete video.play;
          video.currentTime = video.buffered.start(0);
          await video.play();
        });
        await page.waitForFunction(hasHistogram, undefined, { timeout: 2000 });
        // A stopped encoder can leave decoded/buffered images in the browser.
        // Backend liveness must take precedence over those histogram samples.
        camera.preview_active = false;
        await page.locator('.stream-badge.offline').waitFor();
        assert.equal(await page.evaluate(histogramIsFlat), true,
          'An inactive preview clears the histogram even while buffered frames remain');
        camera.online = false;
        camera.input_fps = camera.stream_fps = camera.publisher_count = 0;
        await page.getByText('Topic offline', { exact: true }).first().waitFor();
        assert.equal(await page.evaluate(histogramIsFlat), true,
          'An offline camera with zero publishers has no ghost histogram');
        await page.waitForTimeout(2500);
        assert.equal(await page.evaluate(histogramIsFlat), true,
          'Late samples cannot repopulate an offline histogram');
        camera.online = camera.preview_active = true;
        camera.input_fps = camera.stream_fps = 15;
        camera.publisher_count = 1;
        await page.waitForFunction(hasHistogram, undefined, { timeout: 7000 });
        if (variant === 'standard') {
          camera.width = camera.height = 5064;
          await page.getByText('5064 × 5064', { exact: true }).waitFor();
          const square = await page.locator('.camera-frame').boundingBox();
          assert.ok(Math.abs(square.width - square.height) < 2, 'Square source must have a square grid preview');
          const count = streamRequests.length;
          const detailResponse = page.waitForResponse((response) => response.url().includes('view=detail') && response.status() === 200);
          await page.getByRole('button', { name: 'Enlarge Camera 1', exact: true }).click();
          await detailResponse;
          await page.getByRole('toolbar', { name: 'Detail view controls' }).waitFor();
          await page.waitForFunction(() => document.querySelector('video').currentTime > .1);
          await page.waitForFunction(() => {
            const canvas = document.querySelector('.focus-canvas.active');
            return canvas?.width === 1920 && canvas?.height === 1080;
          });
          assert.deepEqual(await page.evaluate(() => window.__focusUploads.at(-1)),
            { width: 1920, height: 1080, source: 'video' }, 'Detail peaking uses the fixed Full-HD canvas');
          const url = new URL(streamRequests.at(-1), 'http://localhost');
          assert.equal(url.searchParams.get('view'), 'detail');
          assert.ok(Number(url.searchParams.get('zoom')) > 4);
          const detailCount = streamRequests.length;
          await page.getByRole('button', { name: 'Fit', exact: true }).click();
          const deadline = Date.now() + 2000;
          while (roiUpdates.at(-1)?.get('zoom') !== '1') {
            assert.ok(Date.now() < deadline, 'ROI control reaches the backend');
            await page.waitForTimeout(50);
          }
          assert.equal(streamRequests.length, detailCount, 'ROI controls must not reconnect the stream');
          await page.getByRole('button', { name: '1:1', exact: true }).click();
          await page.waitForTimeout(200);
          const beforePan = Number(roiUpdates.at(-1).get('x'));
          await page.mouse.move(600, 700);
          await page.mouse.down();
          await page.mouse.move(450, 700, { steps: 6 });
          await page.mouse.up();
          const panDeadline = Date.now() + 2000;
          while (Number(roiUpdates.at(-1).get('x')) <= beforePan) {
            assert.ok(Date.now() < panDeadline, 'Dragging pans the backend ROI');
            await page.waitForTimeout(50);
          }
          assert.equal(streamRequests.length, detailCount, 'Panning keeps the same video connection');
          await page.keyboard.press('Escape');
          assert.equal(await page.locator('.camera-frame.expanded').count(), 0);
          assert.ok(streamRequests.length > count);
          camera.width = 320; camera.height = 240;
        }
      }
      assert.deepEqual(errors, []);
      console.log(`PASS: ${standalone ? 'standalone' : 'React'} ${variant}: visible video, decoded frames, focus overlay${standalone ? '' : ', histogram timeout/offline/recovery, focus toggle'}`);
      await context.close();
    }
  }
} finally {
  await browser.close();
  server.closeAllConnections();
  await new Promise((done) => server.close(done));
}
