import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

// Serialize restarts and shutdown so only one calibration owns these TF frames.
export function createCalibrationTf(options, log) {
  const enabled = options.publishCalibrationTf ??
    (process.env.PUBLISH_CALIBRATION_TF || 'false').trim().toLowerCase() === 'true';
  const python = options.python ?? process.env.MCCS_PYTHON_EXECUTABLE ?? '/opt/mccs/python/bin/python3';
  const script = options.calibrationTfScript ?? process.env.ROS_CALIBRATION_TF_SCRIPT ??
    '/opt/mccs/ros2/lib/ros2_multicam_interface/publish_calibration_tf.py';
  let child = null, done = null, closing = false, running = false, calibration = null, error = '';
  let queue = Promise.resolve();
  const schedule = (operation) => {
    const result = queue.then(operation);
    queue = result.catch(() => {});
    return result;
  };
  async function stop() {
    const current = child;
    if (!current) return;
    const timer = setTimeout(() => current.kill('SIGKILL'), 2000);
    current.kill('SIGTERM');
    try { await done; } finally { clearTimeout(timer); }
  }
  return {
    get status() { return { enabled, running, calibration, error, pid: child?.pid ?? null }; },
    update(path) {
      return schedule(async () => {
        await stop();
        calibration = null;
        error = '';
        if (closing || !enabled || !path) return;
        const current = spawn(python, [script, '--settings-file', options.config, '--calibration-file', path],
          { stdio: ['ignore', 'pipe', 'pipe'] });
        child = current;
        done = new Promise((resolve) => current.once('close', resolve));
        let accept, reject;
        const ready = new Promise((resolve, fail) => { accept = resolve; reject = fail; });
        const timer = setTimeout(() => reject(new Error('ROS transform publisher startup timed out')), 10000);
        current.once('error', (reason) => reject(reason));
        current.once('close', (code, signal) => {
          if (child === current) { child = null; running = false; }
          if (code !== 0 && signal !== 'SIGTERM' && !closing) {
            error ||= `ROS transform publisher exited (${signal ?? code})`;
            log('stderr', error);
          }
          reject(new Error(error || 'ROS transform publisher stopped before becoming ready'));
        });
        createInterface({ input: current.stdout }).on('line', (line) => {
          let event;
          try { event = JSON.parse(line); } catch { log('stdout', `[tf] ${line}`); return; }
          if (event.event === 'ready') {
            running = true;
            calibration = path;
            log('stdout', `Publishing ROS TF from ${path} (${event.transforms} transforms, parent ${event.parent})`);
            accept();
          } else if (event.error) {
            error = event.error;
            reject(new Error(error));
          }
        });
        createInterface({ input: current.stderr }).on('line', (line) => log('stderr', `[tf] ${line}`));
        try { await ready; }
        catch (reason) {
          error = reason.message;
          log('stderr', `ROS transform publisher: ${error}`);
          await stop();
        } finally { clearTimeout(timer); }
      });
    },
    close() { closing = true; return schedule(stop); },
  };
}
