#!/usr/bin/env python3
"""Verify a source-free production image can start and restart MCCS offline.

Run in the final image with `docker run --network none ...`. No compiler,
package installation, source checkout, physical cameras or GPU is needed.
"""
import json
import os
from pathlib import Path
import shutil
import signal
import socket
import subprocess
import tempfile
import time
import urllib.error
import urllib.request


def free_port():
    with socket.socket() as listener:
        listener.bind(('127.0.0.1', 0))
        return listener.getsockname()[1]


def main():
    for executable in ['gcc', 'g++', 'c++', 'make', 'colcon', 'npm', 'npx']:
        assert shutil.which(executable) is None, executable
    assert not Path('/workspaces/ros2_ws').exists()
    assert not Path('/opt/mccs/web/node_modules').exists()
    binaries = [Path('/opt/mccs/ros2/lib/ros2_multicam_interface') / executable for executable in
        ['camera_tab_ros2_web_streamer', 'calibration_tab_ros2_image_recorder']]
    binaries.append(Path('/opt/mccs/calibration/bin/Multi_Camera_Calibration'))
    mtimes = {path: path.stat().st_mtime_ns for path in binaries}
    subprocess.run(['/usr/local/bin/mccs-check-runtime'], check=True)
    with tempfile.TemporaryDirectory(prefix='mccs-runtime-') as temporary:
        root = Path(temporary)
        data = root / 'data'; data.mkdir()
        config = root / 'settings.json'
        settings = json.loads(Path('/home/docker/workspace/cfg/CameraCalibrationSettings.json').read_text())
        settings['serial_numbers'] = ['101', '202']
        settings['main_cam_serial'] = '101'
        settings['savedir'] = str(data / 'calibration')
        config.write_text(json.dumps(settings))
        port, streamer_port = free_port(), free_port()
        while streamer_port == port:
            streamer_port = free_port()
        environment = {**os.environ, 'PORT': str(port), 'STREAMER_PORT': str(streamer_port),
            'CAMERA_CALIBRATION_FILE': str(config), 'CALIBRATION_DATA': str(data),
            'ROS_DOMAIN_ID': '129', 'ROS_AUTOMATIC_DISCOVERY_RANGE': 'LOCALHOST',
            'STREAMER_ENCODER': 'libx264'}
        def request(path, method='GET', timeout=3):
            req = urllib.request.Request(f'http://127.0.0.1:{port}{path}', method=method)
            return urllib.request.urlopen(req, timeout=timeout)
        network_probe = urllib.request.build_opener(urllib.request.ProxyHandler({}))
        for attempt, localhost in enumerate(['true', 'false']):
            environment['MCCS_LOCALHOST'] = localhost
            started = time.monotonic()
            with (root / f'start-{attempt}.log').open('w+') as log:
                process = subprocess.Popen(['/mccs-entrypoint.sh', 'node', '/opt/mccs/web/server/server.mjs'],
                    env=environment, stdout=log, stderr=log)
                try:
                    deadline = time.monotonic() + 15
                    while True:
                        assert process.poll() is None
                        try:
                            with request('/healthz') as response:
                                if json.load(response)['streaming']:
                                    break
                        except (OSError, urllib.error.URLError):
                            pass
                        assert time.monotonic() < deadline, 'GUI did not start'
                        time.sleep(0.1)
                    with request('/') as response:
                        assert '<title>MultiCam Control Studio ROS2</title>' in response.read().decode()
                    network_url = f'http://127.0.0.2:{port}/'
                    if localhost == 'true':
                        try:
                            with network_probe.open(network_url, timeout=1):
                                pass
                        except urllib.error.URLError:
                            pass
                        else:
                            raise AssertionError('Localhost-only GUI accepted a connection on another address')
                    else:
                        with network_probe.open(network_url, timeout=3) as response:
                            assert response.status == 200
                    with request('/api/cameras') as response:
                        cameras = json.load(response)
                        assert cameras['configured_cameras'] == 2
                        assert cameras['online_cameras'] == 0
                        assert all(camera['input_fps'] == camera['stream_fps'] == 0 for camera in cameras['cameras'])
                    # The packaged service reports workstation usage even when
                    # no ROS publishers are available. CPU needs two samples.
                    usage_deadline = time.monotonic() + 6
                    while True:
                        with request('/local-api/system/status') as response:
                            usage = json.load(response)
                        assert usage['ramTotalBytes'] > 0, usage
                        assert 0 <= usage['ramUsedBytes'] <= usage['ramTotalBytes'], usage
                        if usage['cpuPercent'] is not None:
                            assert 0 <= usage['cpuPercent'] <= 100, usage
                            break
                        assert time.monotonic() < usage_deadline, usage
                        time.sleep(.1)
                    with request('/local-api/recorder/config', timeout=10) as response:
                        assert len(json.load(response)['cameras']) == 2
                    with request('/local-api/camera-stream/status') as response:
                        status = json.load(response)
                        assert status['streaming']
                        assert not status['busy']
                        assert status['service'] == environment.get('ROS_CAMERA_CONTROL_SERVICE', '/camera/start_stop')
                    print(f'PASS: offline runtime start {attempt + 1}, MCCS_LOCALHOST={localhost}, '
                          f'GUI ready in {time.monotonic() - started:.2f}s', flush=True)
                except BaseException:
                    log.flush(); log.seek(0); print(log.read(), flush=True)
                    raise
                finally:
                    process.send_signal(signal.SIGTERM)
                    try:
                        assert process.wait(timeout=15) == 0
                    except subprocess.TimeoutExpired:
                        process.kill(); process.wait(); raise
                log.flush(); log.seek(0)
                output = log.read()
                for forbidden in ['colcon build', 'npm ci', 'npm install', 'npm run build', 'cmake --build']:
                    assert forbidden not in output, output
        assert {path: path.stat().st_mtime_ns for path in binaries} == mtimes
    print('PASS: no native compiler/build runner or source checkout; prebuilt binaries unchanged')


if __name__ == '__main__':
    main()
