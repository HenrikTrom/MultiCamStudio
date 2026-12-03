#!/usr/bin/env python3
"""ROS integration: selected image topic -> PNG capture -> intrinsics and heatmap."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import time
from urllib.parse import quote
from urllib.request import Request, urlopen

import cv2
import numpy as np
import rclpy
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import Image


def main():
    rclpy.init()
    node = rclpy.create_node('mccs_single_camera_pipeline_test')
    topic = f'/mccs_single_test_{os.getpid()}/rgb'
    publisher = node.create_publisher(Image, topic, qos_profile_sensor_data)
    other_topic = topic + '_other'
    other_publisher = node.create_publisher(Image, other_topic, qos_profile_sensor_data)
    board = cv2.aruco.CharucoBoard((11, 7), 80, 60, cv2.aruco.getPredefinedDictionary(0))
    board.setLegacyPattern(True)
    pattern = board.generateImage((880, 560))
    intrinsic = np.array([[700, 0, 320], [0, 705, 240], [0, 0, 1]], dtype=float)
    texture = np.array([[0, 0], [879, 0], [879, 559], [0, 559]], np.float32)
    board_corners = np.array([[0, 0, 0], [880, 0, 0], [880, 560, 0], [0, 560, 0]], dtype=float)
    generator = np.random.default_rng(2026)
    scenes = []
    for _ in range(24):
        rotation, _ = cv2.Rodrigues(generator.uniform([-0.4, -0.4, -0.15], [0.4, 0.4, 0.15]))
        translation = np.array([-440, -280, 1500]) + generator.uniform([-80, -60, -150], [80, 60, 150])
        camera_points = board_corners @ rotation.T + translation
        pixels = camera_points @ intrinsic.T
        pixels = (pixels[:, :2] / pixels[:, 2:]).astype(np.float32)
        transform = cv2.getPerspectiveTransform(texture, pixels)
        image = cv2.warpPerspective(pattern, transform, (640, 480), borderValue=255)
        scenes.append(cv2.cvtColor(image, cv2.COLOR_GRAY2RGB))
    stop = threading.Event()
    epoch = time.time_ns()

    def publish():
        sequence = 0
        while not stop.is_set():
            message = Image()
            message.width, message.height, message.step, message.encoding = 640, 480, 640 * 3, 'rgb8'
            message.header.stamp.sec, message.header.stamp.nanosec = divmod(epoch + sequence * 50_000_000, 1_000_000_000)
            message.data = scenes[(sequence // 10) % len(scenes)].tobytes()
            publisher.publish(message)
            other = Image()
            other.width, other.height, other.step, other.encoding = 320, 240, 960, 'rgb8'
            other.header = message.header
            other.data = bytes([17, 60, 90]) * (320 * 240)
            other_publisher.publish(other)
            sequence += 1
            stop.wait(0.05)

    thread = threading.Thread(target=publish)
    thread.start()
    try:
        with tempfile.TemporaryDirectory(prefix='mccs-single-pipeline-') as temporary:
            root = Path(temporary)
            settings = {'serial_numbers': ['101', '202'], 'main_cam_serial': '101',
                        'pattern_size_first': 11, 'pattern_size_second': 7, 'charuco_params_dict': 0,
                        'charuco_params_square_size': 80, 'charuco_params_marker_to_square_ratio': 0.75,
                        'charuco_params_marker_border_pixel': 1, 'charuco_params_border_size': 1,
                        'calibration_capture_frames': 18, 'calibration_capture_interval_ms': 500}
            config = root / 'settings.json'
            config.write_text(json.dumps(settings))
            repository = Path(__file__).resolve().parents[4]
            scripts = Path(__file__).resolve().parents[1] / 'scripts'
            workflow = repository / 'build/modules/MultiCamStudio/frontend/server/workflows.mjs'
            executable = os.environ.get('ROS_CALIBRATION_RECORDER_EXECUTABLE', '/opt/mccs/ros2/lib/ros2_multicam_interface/calibration_tab_ros2_image_recorder')
            service = root / 'service.mjs'
            service.write_text(f'''
import {{ createServer }} from 'node:http';
import {{ createWorkflows }} from {json.dumps(str(workflow))};
const workflows = createWorkflows({{
  config: {json.dumps(str(config))}, dataRoot: {json.dumps(str(root))},
  python: {json.dumps(sys.executable)}, captureExecutable: {json.dumps(executable)},
  heatmapScript: {json.dumps(str(scripts / 'calibration_heatmaps.py'))},
  singleCalibrator: {json.dumps(str(scripts / 'single_camera_calibration.py'))},
  liveScript: {json.dumps(str(scripts / 'calibration_live.py'))},
  publishCalibrationTf: false, publishCalibrationCameraInfo: false,
  cameraMetadata: async () => ({{ cameras: [] }}),
  topicDiscovery: async () => [{{ name: {json.dumps(topic)}, types: ['sensor_msgs/msg/Image'] }}, {{ name: {json.dumps(other_topic)}, types: ['sensor_msgs/msg/Image'] }}],
}});
const server = createServer(async (req, res) => {{
  const url = new URL(req.url, 'http://localhost');
  if (!await workflows.handle(req, res, url.pathname, url)) {{ res.writeHead(404); res.end(); }}
}});
server.listen(0, '127.0.0.1', () => console.log('PORT=' + server.address().port));
process.on('SIGTERM', async () => {{ await workflows.close(); server.closeAllConnections(); server.close(); }});
''')
            log_path = root / 'service.log'
            with log_path.open('w') as log:
                service_process = subprocess.Popen(['node', str(service)], stdout=log, stderr=log)
                try:
                    end = time.monotonic() + 10
                    port = None
                    while port is None:
                        for line in log_path.read_text().splitlines():
                            if line.startswith('PORT='):
                                port = int(line[5:])
                        assert service_process.poll() is None and time.monotonic() < end, log_path.read_text()
                        time.sleep(0.05)
                    base = f'http://127.0.0.1:{port}/local-api/'

                    def call(path, values=None):
                        data = None if values is None else json.dumps(values).encode()
                        with urlopen(Request(base + path, data=data, headers={'Content-Type': 'application/json'}), timeout=10) as response:
                            return json.load(response)

                    live_path = 'single-camera-calibration/live?topic=' + quote(topic, safe='')
                    end = time.monotonic() + 10
                    while True:
                        live = call(live_path)
                        if live['cameras'][0].get('online'):
                            break
                        assert time.monotonic() < end, (live, log_path.read_text())
                        time.sleep(0.1)
                    with urlopen(f'http://127.0.0.1:{port}' + live['cameras'][0]['imageUrl']) as response:
                        preview = cv2.imdecode(np.frombuffer(response.read(), np.uint8), cv2.IMREAD_COLOR)
                        assert preview.shape[1] <= 480 and preview.shape[0] <= 360
                    # Hand-Eye and Stereo use independent preview workers and selected topics.
                    preview_paths = [
                        ('hand-eye-calibration/live?topic=' + quote(other_topic, safe=''), [other_topic]),
                        ('stereo-camera-calibration/live?topic=' + quote(other_topic, safe='') + '&topic=' + quote(topic, safe=''), [other_topic, topic]),
                    ]
                    for preview_path, expected_topics in preview_paths:
                        end = time.monotonic() + 10
                        while True:
                            preview_state = call(preview_path)
                            if all(camera.get('online') for camera in preview_state['cameras']):
                                break
                            assert time.monotonic() < end, (preview_state, log_path.read_text())
                            time.sleep(0.1)
                        assert [camera['topic'] for camera in preview_state['cameras']] == expected_topics
                        assert preview_state['session'] is None
                        for camera in preview_state['cameras']:
                            with urlopen(f'http://127.0.0.1:{port}' + camera['imageUrl']) as response:
                                image = cv2.imdecode(np.frombuffer(response.read(), np.uint8), cv2.IMREAD_COLOR)
                                assert image.shape[:2] == ((240, 320) if camera['topic'] == other_topic else (360, 480))
                    live_during_capture = False
                    call('single-camera-calibration/run', {'topic': topic, 'delaySeconds': 0, 'distortionModel': 'rational_polynomial'})
                    end = time.monotonic() + 35
                    while True:
                        state = call('single-camera-calibration/status')
                        live = call(live_path)
                        coverage = live['cameras'][0].get('coverage')
                        if state['running'] and coverage and coverage['frames'] > 0:
                            live_during_capture = True
                        if not state['running']:
                            break
                        assert time.monotonic() < end, log_path.read_text()
                        time.sleep(0.1)
                    assert state['result']['success'], (state, log_path.read_text())
                    assert live_during_capture, 'Coverage updates before calibration finishes'
                    end = time.monotonic() + 15
                    while True:
                        live = call(live_path)
                        if live['cameras'][0].get('coverage', {}).get('frames') == 18:
                            break
                        assert time.monotonic() < end, live
                        time.sleep(0.1)
                    assert live['cameras'][0]['coverage']['detectedFrames'] == 18
                    session = Path(state['sessionDirectory'])
                    manifest = json.loads((session / 'capture/session.json').read_text())
                    assert manifest['serial_numbers'] == [state['heatmaps']['cameras'][0]['serial']]
                    assert manifest['topics'] == [topic] and manifest['frames'] == 18
                    images = sorted((session / 'capture/images').glob('*.png'))
                    assert len(images) == 18
                    for path in images:
                        rgb = cv2.cvtColor(cv2.imread(str(path)), cv2.COLOR_BGR2RGB)
                        assert any(np.array_equal(rgb, original) for original in scenes), 'PNG pixels changed'
                    rows = [json.loads(line) for line in (session / 'capture/frame_timestamps.jsonl').read_text().splitlines()]
                    assert all(current['source_timestamps_ns'][0] - previous['source_timestamps_ns'][0] >= 500_000_000
                               for previous, current in zip(rows, rows[1:]))
                    result = call('single-camera-calibration/latest-json')
                    assert len(result['CAMERAS']) == 1 and 'Extrinsic' not in result['CAMERAS'][0]
                    assert len(result['CAMERAS'][0]['Distortion']) == 8
                    assert result['CAMERAS'][0]['distortion_model'] == 'rational_polynomial'
                    assert result['reprojection_error'] == state['result']['report']
                    assert result['reprojection_error']['total_frames'] == 18
                    assert result['reprojection_error']['used_frames'] == 18
                    assert len(result['reprojection_error']['image_errors']) == 18
                    assert all(row['status'] == 'evaluated' for row in result['reprojection_error']['image_errors'])
                    assert state['result']['report']['mean_reprojection_error_px'] < 0.5
                    assert state['heatmaps']['cameras'][0]['detectedFrames'] == 18
                    with urlopen(f'http://127.0.0.1:{port}' + state['heatmaps']['cameras'][0]['url']) as response:
                        assert '<svg' in response.read().decode()
                    assert call('calibration/status')['result'] is None
                    print('PASS: one selected ROS topic -> 18 original PNGs -> intrinsic-only JSON and heatmap', flush=True)
                finally:
                    service_process.send_signal(signal.SIGTERM)
                    try:
                        service_process.wait(timeout=10)
                    except subprocess.TimeoutExpired:
                        service_process.kill()
                        service_process.wait()
    finally:
        stop.set()
        thread.join()
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
