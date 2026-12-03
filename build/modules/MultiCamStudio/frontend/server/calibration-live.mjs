import { mkdir, readFile, rm, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

// A lease keeps ROS subscriptions alive while a tab is being viewed. Switching
// tabs or closing the browser releases previews even if an unload never arrives.
export function createCalibrationLive({ root, python, script, settings, state, launch, terminate, serveFile, log }) {
  const workers = new Map();
  let queue = Promise.resolve();
  let closed = false;
  const serialize = (action) => {
    const result = queue.then(action);
    queue = result.catch(() => {});
    return result;
  };
  async function stop(mode) {
    const worker = workers.get(mode);
    if (!worker) return;
    workers.delete(mode);
    await terminate(worker.process);
    await rm(worker.directory, { recursive: true, force: true });
  }
  const timer = setInterval(() => void serialize(async () => {
    for (const [mode, worker] of workers) if (Date.now() - worker.lastRequest > 15000) await stop(mode);
  }).catch(() => {}), 5000);
  timer.unref();
  return {
    close: async () => {
      closed = true; clearInterval(timer);
      await serialize(async () => { for (const mode of workers.keys()) await stop(mode); });
    },
    handle: async (request, response, path, url) => {
      const match = path.match(/^\/local-api\/(calibration|single-camera-calibration|hand-eye-calibration|stereo-camera-calibration)\/live(?:\/images\/([A-Za-z0-9_]+))?$/);
      if (!match || !['GET', 'HEAD'].includes(request.method)) return false;
      const mode = match[1];
      const reply = (status, value) => {
        response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
        response.end(JSON.stringify(value));
      };
      try {
        await serialize(async () => {
          if (closed) throw new Error('MCCS is shutting down');
          let worker = workers.get(mode);
          if (match[2]) {
            if (!worker || url.searchParams.get('worker') !== worker.id || !worker.config.serial_numbers.includes(match[2])) {
              reply(404, { error: 'Calibration preview is no longer available' }); return;
            }
            await serveFile(request, response, join(worker.directory, `cam${match[2]}.jpg`), 'image/jpeg');
            return;
          }
          const config = await settings(mode, url.searchParams.getAll('topic'));
          const key = JSON.stringify(config);
          if (worker && (worker.key !== key || (worker.error && Date.now() >= worker.retryAt))) { await stop(mode); worker = null; }
          if (!worker) {
            const id = randomUUID();
            const directory = join(await root(), 'live-' + id);
            await mkdir(directory, { recursive: true });
            const snapshot = join(directory, 'settings.json');
            await writeFile(snapshot, JSON.stringify(config));
            worker = { id, key, directory, config, lastRequest: Date.now(),
              process: launch(python, [script, snapshot, directory], {}, log(mode)) };
            const started = worker;
            worker.process.done.then((result) => {
              started.error = result.error || 'Live calibration preview stopped';
              started.retryAt = Date.now() + 5000;
            });
            workers.set(mode, worker);
          }
          worker.lastRequest = Date.now();
          const current = state(mode);
          const images = current.sessionDirectory ? join(current.sessionDirectory, 'capture', 'images') : null;
          const temporary = join(worker.directory, 'control.tmp.json');
          await writeFile(temporary, JSON.stringify({ images }));
          await rename(temporary, join(worker.directory, 'control.json'));
          const value = await readFile(join(worker.directory, 'summary.json'), 'utf8').then(JSON.parse).catch(() => null);
          // Never display coverage from the previous topic/session while resetting.
          const cameras = value?.cameras ?? config.serial_numbers.map((serial, i) => ({ serial, topic: config.image_topics[i], online: false }));
          reply(200, { ...value, error: worker.error || value?.error || '', session: current.sessionDirectory, worker: worker.id, cameras: cameras.map((camera) => ({ ...camera, coverage: value?.images === images ? camera.coverage : null,
            imageUrl: camera.receivedAt ? `/local-api/${mode}/live/images/${camera.serial}?worker=${worker.id}&v=${camera.receivedAt}` : null })) });
        });
      } catch (error) { reply(400, { error: error.message }); }
      return true;
    },
  };
}
