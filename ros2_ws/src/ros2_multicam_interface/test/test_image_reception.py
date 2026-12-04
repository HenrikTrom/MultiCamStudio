#!/usr/bin/env python3
"""Low-rate, delayed synchronized delivery and preview sharing over real ROS."""
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
from urllib.request import urlopen
from urllib.error import HTTPError

import cv2
import rclpy
from rclpy.qos import QoSProfile, ReliabilityPolicy
from sensor_msgs.msg import Image

BIN = '/opt/mccs/ros2/lib/ros2_multicam_interface/'
STREAMER = os.environ.get('ROS_STREAMER_EXECUTABLE', BIN + 'camera_tab_ros2_web_streamer')
RECORDER = os.environ.get('ROS_CALIBRATION_RECORDER_EXECUTABLE', BIN + 'calibration_tab_ros2_image_recorder')


def run(rate, width, height, mismatch=False, count=4, calibration=False, shared=True):
    ids = [str(101 + i) for i in range(count)]
    topic_base = f'/reception_{os.getpid()}_{rate}_{width}_{count}_{int(mismatch)}_{int(calibration)}/camera_'
    node = rclpy.create_node('reception_test')
    publishers = [node.create_publisher(Image, topic_base + sn, QoSProfile(depth=2, reliability=ReliabilityPolicy.RELIABLE)) for sn in ids]
    stop = threading.Event()
    started, epoch = time.monotonic(), time.time_ns()
    errors = []

    def publish(index):
        try:
            message = Image()
            message.width, message.height, message.step, message.encoding = width, height, width * 3, 'rgb8'
            message.data = bytes([20 + index * 30, 70, 120]) * (width * height)
            sequence = 0
            while not stop.is_set():
                # Delivery is allowed to be over one input period late. Exposure
                # headers still match and must not be changed to receipt times.
                due = started + sequence / rate + index / (count - 1)
                if stop.wait(max(0, due - time.monotonic())):
                    break
                stamp = epoch + round(sequence * 1e9 / rate) + (index * 20_000_000 if mismatch else 0)
                message.header.stamp.sec, message.header.stamp.nanosec = divmod(stamp, 1_000_000_000)
                publishers[index].publish(message)
                sequence += 1
        except BaseException as e:
            errors.append(str(e))

    workers = [threading.Thread(target=publish, args=(i,)) for i in range(len(ids))]
    processes = []
    try:
        with tempfile.TemporaryDirectory(prefix='mccs-reception-') as temporary:
            root = Path(temporary)
            config = {'serial_numbers': ids, 'pattern_size_first': 5, 'pattern_size_second': 4,
                      'charuco_params_dict': 0, 'charuco_params_square_size': 40,
                      'charuco_params_marker_to_square_ratio': .75, 'charuco_params_marker_border_pixel': 1,
                      'calibration_capture_frames': 3, 'calibration_capture_interval_ms': 500}
            snapshot = root / 'settings.json'; snapshot.write_text(json.dumps(config))
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]
            env = {**os.environ, 'CAMERA_CALIBRATION_FILE': str(snapshot), 'STREAMER_PORT': str(port),
                   'ROS_IMAGE_TOPIC_TEMPLATE': topic_base + '{serial}', 'ROS_IMAGE_RELIABILITY': 'auto',
                   'STREAMER_ENCODER': 'libx264', 'RECORD_BUFFER_MIB': '16', 'RECORD_START_TIMEOUT_SEC': '5', 'RECORD_SYNC_TOLERANCE_MS': '5'}
            with (root / 'processes.log').open('w+') as log:
                def launch(command):
                    p = subprocess.Popen(command, env=env, stdout=log, stderr=log); processes.append(p); return p
                streamer = launch([STREAMER])
                for worker in workers:
                    worker.start()
                base = f'http://127.0.0.1:{port}'
                def status():
                    with urlopen(base + '/api/cameras', timeout=3) as response:
                        return json.load(response)['cameras']
                deadline = time.monotonic() + 15
                while True:
                    try:
                        cameras = status()
                        if all(c['online'] and c['subscription_reliability'] == 'reliable' for c in cameras):
                            break
                    except OSError:
                        pass
                    assert time.monotonic() < deadline, (root / 'processes.log').read_text()
                    time.sleep(.1)
                live_config = root / 'live.json'
                live_settings = {**config, 'image_topics': [topic_base + sn for sn in ids]}
                if shared:
                    live_settings['preview_urls'] = [base + f'/api/cameras/{i}/snapshot' for i in range(count)]
                live_config.write_text(json.dumps(live_settings))
                live_dir = root / 'live'; live_dir.mkdir()
                live = launch([sys.executable, str(Path(__file__).resolve().parents[1] / 'scripts/calibration_live.py'), str(live_config), str(live_dir)])
                deadline = time.monotonic() + 10
                for _ in range(25):
                    assert streamer.poll() is None and live.poll() is None
                    assert all(c['online'] for c in status()), 'Low-rate live topic flickered offline'
                    time.sleep(.1)
                while not (live_dir / 'summary.json').exists():
                    assert time.monotonic() < deadline
                    time.sleep(.05)
                summary = json.loads((live_dir / 'summary.json').read_text())
                assert all(c['online'] for c in summary['cameras']), summary
                assert all((c['width'], c['height']) == (width, height) for c in summary['cameras'])
                assert all(pub.get_subscription_count() == (1 if shared else 2) for pub in publishers), 'Unexpected raw ROS subscriptions'
                for serial in ids:
                    image = cv2.imread(str(live_dir / f'cam{serial}.jpg'))
                    assert image is not None and image.shape[0] <= 360 and image.shape[1] <= 480
                result_dir = root / 'frame'
                capture = launch([RECORDER,
                                  *([] if calibration else ['--frame']), str(snapshot), str(result_dir)])
                try:
                    code = capture.wait(timeout=15)
                except subprocess.TimeoutExpired:
                    log.flush()
                    print((root / 'processes.log').read_text()[-5000:], flush=True)
                    manifest_path = result_dir / 'session.json'
                    if manifest_path.exists(): print(manifest_path.read_text(), flush=True)
                    raise
                manifest = json.loads((result_dir / 'session.json').read_text())
                if mismatch:
                    assert code != 0 and manifest['frames'] == 0
                    assert manifest['closest_match_skew_ns'] > 5_000_000, manifest
                    assert len(manifest['closest_candidate_timestamps_ns']) == len(ids)
                else:
                    assert code == 0 and manifest['frames'] == (3 if calibration else 1), manifest
                    assert manifest['max_skew_ns'] == 0
                    rows = [json.loads(row) for row in (result_dir / 'frame_timestamps.jsonl').read_text().splitlines()]
                    assert all(row['skew_ns'] == 0 for row in rows)
                    assert len(manifest['subscription_reliability']) == len(ids), manifest
                    for i in range(count):
                        assert manifest['received_frames'][i] == (len(rows) + manifest['dropped_frames'][i] +
                            manifest['capture_interval_skipped_frames'][i] + manifest['unused_buffered_frames'][i]), manifest
                assert not errors, errors
                if calibration:
                    stop.set()
                    deadline = time.monotonic() + 6
                    while any(c['online'] for c in status()) or any(c['online'] for c in
                            json.loads((live_dir / 'summary.json').read_text())['cameras']):
                        assert time.monotonic() < deadline, 'Offline snapshots kept a stopped camera online'
                        time.sleep(.1)
                    try:
                        urlopen(base + '/api/cameras/0/snapshot', timeout=2)
                        raise AssertionError('Offline snapshot returned a stale image')
                    except HTTPError as error:
                        assert error.code == 503
                print(f'PASS: {count} cameras, {rate} Hz {width}x{height}, delayed delivery, shared previews, '
                      f'shared={shared}, calibration={calibration}, mismatch={mismatch}', flush=True)
    finally:
        stop.set()
        for worker in workers:
            if worker.is_alive(): worker.join(timeout=5)
        for p in reversed(processes):
            if p.poll() is None:
                p.send_signal(signal.SIGTERM)
                try: p.wait(timeout=8)
                except subprocess.TimeoutExpired: p.kill(); p.wait()
        node.destroy_node()


if __name__ == '__main__':
    rclpy.init()
    try:
        run(5, 640, 480, calibration=True)
        run(10, 2096, 1436, count=7)
        run(5, 2532, 2528)
        run(5, 640, 480, shared=False)
        run(5, 640, 480, mismatch=True)
    finally:
        rclpy.shutdown()
