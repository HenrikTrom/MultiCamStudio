import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';

export function createCameraControl(options, log) {
  const service = options.cameraService ?? process.env.ROS_CAMERA_CONTROL_SERVICE ?? '/camera/start_stop';
  const script = options.cameraControlScript ?? process.env.ROS_CAMERA_CONTROL_SCRIPT ??
    '/opt/mccs/ros2/lib/ros2_multicam_interface/camera_control.py';
  const python = options.python ?? process.env.MCCS_PYTHON_EXECUTABLE ?? '/opt/mccs/python/bin/python3';
  const timeout = options.cameraControlTimeout ?? 10;
  let child = null;
  let pending = null;
  let closing = false;
  let monitor = null;
  let monitorDone = null;
  let restartTimer;
  let available = false;
  const append = (stream, message) => log(stream, `[camera-control] ${message}`);
  const setAvailable = (value) => {
    if (available !== value) append('stdout', `Service ${service} is ${value ? 'available' : 'unavailable'}`);
    available = value;
  };
  function watch() {
    if (closing || options.cameraServiceAvailability) return;
    const current = spawn(python, [script, '--service', service, '--watch'], { stdio: ['ignore', 'pipe', 'pipe'] });
    monitor = current;
    monitorDone = new Promise((done) => current.once('close', done));
    createInterface({ input: current.stdout }).on('line', (line) => {
      try {
        const status = JSON.parse(line);
        if (status.event === 'service_status' && typeof status.available === 'boolean') setAvailable(status.available);
      } catch { /* Only structured service-discovery updates affect availability. */ }
    });
    createInterface({ input: current.stderr }).on('line', (line) => { if (!closing) append('stderr', line); });
    current.once('error', (error) => { setAvailable(false); if (!closing) append('stderr', error.message); });
    current.once('close', () => {
      monitor = null;
      setAvailable(false);
      if (!closing) restartTimer = setTimeout(watch, 2000);
    });
  }
  watch();
  return {
    get service() { return service; },
    get busy() { return pending !== null; },
    async available() {
      if (closing) return false;
      if (options.cameraServiceAvailability) {
        try { return Boolean(await options.cameraServiceAvailability()); } catch { return false; }
      }
      return available;
    },
    async change(running) {
      if (closing) throw Object.assign(new Error('MCCS is shutting down'), { statusCode: 503 });
      if (pending) throw Object.assign(new Error('A camera service request is already in progress'), { statusCode: 409 });
      append('stdout', `Calling ${service}: data=${running}`);
      pending = new Promise((done, reject) => {
        let failure = '';
        child = spawn(python, [script, '--service', service, '--running', String(running), '--timeout', String(timeout)],
          { stdio: ['ignore', 'pipe', 'pipe'] });
        const timer = setTimeout(() => {
          failure = `Camera service ${service} timed out`;
          append('stderr', failure);
          child.kill('SIGKILL');
        }, (timeout * 2 + 2) * 1000);
        for (const stream of ['stdout', 'stderr']) {
          createInterface({ input: child[stream] }).on('line', (line) => {
            if (stream === 'stderr') failure = line;
            append(stream, line);
          });
        }
        child.once('error', (error) => {
          failure = error.message;
          append('stderr', failure);
        });
        child.once('close', (code, signal) => {
          clearTimeout(timer);
          child = null;
          if (code === 0) {
            append('stdout', `Camera ${running ? 'start' : 'stop'} request accepted`);
            done({ requestedRunning: running });
          } else {
            const message = failure || `Camera service call failed (${signal ?? code})`;
            append('stderr', message);
            reject(Object.assign(new Error(message), { statusCode: 502 }));
          }
        });
      });
      try { return await pending; }
      finally { pending = null; }
    },
    async close() {
      closing = true;
      clearTimeout(restartTimer);
      monitor?.kill('SIGTERM');
      child?.kill('SIGKILL');
      const killMonitor = setTimeout(() => monitor?.kill('SIGKILL'), 2000);
      try { await Promise.all([pending?.catch(() => {}), monitorDone]); }
      finally { clearTimeout(killMonitor); }
    },
  };
}
