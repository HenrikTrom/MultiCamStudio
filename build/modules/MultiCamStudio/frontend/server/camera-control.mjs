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
  const append = (stream, message) => log(stream, `[camera-control] ${message}`);
  return {
    get service() { return service; },
    get busy() { return pending !== null; },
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
      child?.kill('SIGKILL');
      await pending?.catch(() => {});
    },
  };
}
