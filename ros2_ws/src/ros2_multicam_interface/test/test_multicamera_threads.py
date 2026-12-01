#!/usr/bin/env python3
"""Concurrent preview, MCAP and calibration capture from four 2096x1476 topics.

Run with the large-image DDS test profile and sufficient shared memory. This is
a correctness regression with synthetic publishers, not a hardware benchmark.
"""
import concurrent.futures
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
import urllib.request

import cv2
import numpy as np
import rclpy
from rclpy.qos import qos_profile_sensor_data
from rclpy.serialization import deserialize_message
import rosbag2_py
from sensor_msgs.msg import Image

from test_streamer import capture, EXECUTABLE


def main():
    rclpy.init()
    node = rclpy.create_node('mccs_threaded_rig_test')
    ids = ['101', '202', '303', '404']
    prefix = f'/mccs_threaded_rig_{os.getpid()}/camera_'
    topics = [prefix + sn for sn in ids]
    publishers = [node.create_publisher(Image, topic, qos_profile_sensor_data) for topic in topics]
    colors = [(31 + i * 40, 211 - i * 30, 47 + i * 20) for i in range(len(ids))]
    images = []
    for color in colors:
        image = Image()
        image.width, image.height, image.step, image.encoding = 2096, 1476, 2096 * 3, 'rgb8'
        image.data = bytes(color) * (image.width * image.height)
        images.append(image)
    stop = threading.Event()
    errors = []

    def publish():
        try:
            while not stop.is_set():
                started = time.monotonic()
                timestamp = time.time_ns()
                for index, (publisher, image) in enumerate(zip(publishers, images)):
                    image.header.stamp.sec, image.header.stamp.nanosec = divmod(
                        timestamp + index * 1_000_000, 1_000_000_000)
                    publisher.publish(image)
                stop.wait(max(0, 1 / 15 - (time.monotonic() - started)))
        except BaseException as error:
            errors.append(error)

    worker = threading.Thread(target=publish)
    processes = []
    try:
        with tempfile.TemporaryDirectory(prefix='mccs-threaded-rig-') as temporary:
            folder = Path(temporary)
            config = folder / 'settings.json'
            config.write_text(json.dumps({'serial_numbers': ids, 'calibration_capture_frames': 3,
                                          'calibration_capture_interval_ms': 500}))
            with socket.socket() as sock:
                sock.bind(('127.0.0.1', 0))
                port = sock.getsockname()[1]
            root = Path(EXECUTABLE).parent
            env = {**os.environ, 'CAMERA_CALIBRATION_FILE': str(config), 'STREAMER_PORT': str(port),
                   'STREAMER_ENCODER': 'libx264', 'STREAMER_PREVIEW_FPS': '10',
                   'ROS_IMAGE_TOPIC_TEMPLATE': prefix + '{serial}'}
            with (folder / 'processes.log').open('w+') as log:
                def launch(command):
                    process = subprocess.Popen(command, env=env, stdout=log, stderr=log)
                    processes.append(process)
                    return process

                streamer = launch([EXECUTABLE])
                bag_path = folder / 'bag'
                bag = launch([sys.executable, os.environ.get('ROS_BAG_RECORDER_SCRIPT', str(root / 'record_rosbag.py')),
                              '--output', str(bag_path), '--topics', *topics])
                worker.start()

                def status():
                    with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/cameras', timeout=3) as response:
                        return json.load(response)['cameras']

                try:
                    deadline = time.monotonic() + 20
                    while True:
                        assert not errors, errors
                        assert streamer.poll() is None and bag.poll() is None, 'Service exited during discovery'
                        try:
                            if all(camera['ready'] for camera in status()) and all(
                                    publisher.get_subscription_count() == 2 for publisher in publishers):
                                break
                        except OSError:
                            pass
                        assert time.monotonic() < deadline, 'Four-camera discovery timed out'
                        time.sleep(.1)
                    recorder = launch([os.environ.get('ROS_CALIBRATION_RECORDER_EXECUTABLE',
                        str(root / 'calibration_tab_ros2_image_recorder')), str(config), str(folder / 'capture')])
                    with concurrent.futures.ThreadPoolExecutor(max_workers=4) as pool:
                        previews = list(pool.map(lambda index: capture(port, index, 2), range(len(ids))))
                    assert recorder.wait(timeout=20) == 0, 'Calibration capture failed'
                    cameras = status()
                    assert all(camera['online'] and camera['received_frames'] > 5 for camera in cameras), cameras
                    assert all((camera['width'], camera['height']) == (2096, 1476) for camera in cameras)
                    for index, (rate, _, video) in enumerate(previews):
                        assert 3 < rate <= 10.2, (index, rate)
                        path = folder / f'preview-{index}.mp4'
                        path.write_bytes(video)
                        subprocess.run(['ffmpeg', '-v', 'error', '-xerror', '-i', str(path),
                                        '-f', 'null', '-'], check=True, timeout=15)
                    rows = [json.loads(row) for row in (folder / 'capture/frame_timestamps.jsonl').read_text().splitlines()]
                    assert len(rows) == 3 and all(row['skew_ns'] == 3_000_000 for row in rows), rows
                    for sn, color in zip(ids, colors):
                        for index in range(1, 4):
                            image = cv2.imread(str(folder / f'capture/images/cam{sn}-{index:04d}.png'))
                            assert image.shape == (1476, 2096, 3)
                            assert np.all(image == color[::-1]), (sn, index)
                    bag.send_signal(signal.SIGTERM)
                    assert bag.wait(timeout=25) == 0, 'MCAP did not finalize'
                    assert json.loads((bag_path / 'session.json').read_text())['status'] == 'complete'
                    reader = rosbag2_py.SequentialReader()
                    reader.open(rosbag2_py.StorageOptions(uri=str(bag_path), storage_id='mcap'),
                                rosbag2_py.ConverterOptions('', ''))
                    assert {entry.name for entry in reader.get_all_topics_and_types()} == set(topics)
                    seen = set()
                    while reader.has_next() and len(seen) < len(topics):
                        topic, data, timestamp = reader.read_next()
                        if topic in seen:
                            continue
                        image = deserialize_message(data, Image)
                        assert timestamp > 0 and (image.width, image.height) == (2096, 1476)
                        assert bytes(image.data) == bytes(colors[topics.index(topic)]) * (2096 * 1476)
                        seen.add(topic)
                    assert seen == set(topics)
                    streamer.terminate()
                    assert streamer.wait(timeout=5) == 0
                    print('PASS: four 2096x1476 inputs; concurrent decodable previews, synchronized lossless PNG sets, exact MCAP images, graceful shutdown')
                except BaseException:
                    log.flush()
                    log.seek(0)
                    print(log.read())
                    raise
                finally:
                    stop.set()
                    worker.join(timeout=5)
                    for process in processes:
                        if process.poll() is None:
                            process.terminate()
                            try:
                                process.wait(timeout=25)
                            except subprocess.TimeoutExpired:
                                process.kill()
                                process.wait()
    finally:
        stop.set()
        if worker.is_alive():
            worker.join()
        node.destroy_node()
        rclpy.shutdown()


if __name__ == '__main__':
    main()
