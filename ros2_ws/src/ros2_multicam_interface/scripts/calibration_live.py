#!/usr/bin/env python3
"""Low-resolution calibration previews and incremental coverage of recorded PNGs."""
import argparse
import json
import os
from pathlib import Path
import signal
import time
import threading
from urllib.request import urlopen

import cv2
import numpy as np
from calibration_heatmaps import corner_cells, coverage
from charuco_detector import create_detector


def atomic_json(path, value):
    temporary = path.with_suffix('.tmp.json')
    temporary.write_text(json.dumps(value) + '\n')
    temporary.replace(path)


class RecordedCoverage:
    """Consume each atomically published PNG once; reset when the session changes."""
    def __init__(self, settings):
        self.detector = create_detector(settings)
        self.serials = settings['serial_numbers']
        self.directory = None
        self.cameras = {}

    def update(self, directory):
        directory = Path(directory) if directory else None
        if directory != self.directory:
            self.directory = directory
            self.cameras = {}
        if directory is None:
            return
        # One image per camera per tick bounds analysis work and keeps previews responsive.
        for serial in self.serials:
            camera = self.cameras.get(serial)
            index = camera['frames'] + 1 if camera else 1
            path = directory / f'cam{serial}-{index:04d}.png'
            if not all((directory / f'cam{sn}-{index:04d}.png').is_file() for sn in self.serials):
                continue
            image = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
            if image is None:
                raise ValueError(f'Cannot read recorded calibration PNG: {path.name}')
            height, width = image.shape
            if camera is None:
                camera = {'width': width, 'height': height, 'frames': 0, 'detected_frames': 0,
                          'counts': np.zeros((max(10, round(32 * height / width)), 32), np.int32)}
                self.cameras[serial] = camera
            if (width, height) != (camera['width'], camera['height']):
                raise ValueError(f'Recorded image resolution changed for camera {serial}')
            corners, ids, _, _ = self.detector.detectBoard(image)
            if corners is not None and ids is not None and len(ids):
                camera['detected_frames'] += 1
                rows, columns = camera['counts'].shape
                camera['counts'].flat[corner_cells(corners, width, height, columns, rows)] += 1
            camera['frames'] += 1

    def summary(self, serial):
        camera = self.cameras.get(serial)
        if camera is None:
            return None
        return {'width': camera['width'], 'height': camera['height'], 'frames': camera['frames'],
                'detectedFrames': camera['detected_frames'], 'gridCounts': camera['counts'].tolist(),
                **coverage(camera['counts'])}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('settings', type=Path)
    parser.add_argument('output', type=Path)
    args = parser.parse_args()
    settings = json.loads(args.settings.read_text())
    serials, topics = settings['serial_numbers'], settings['image_topics']
    output = args.output
    output.mkdir(parents=True, exist_ok=True)
    tracker = RecordedCoverage(settings)
    sources = settings.get('preview_urls', [None] * len(serials))
    import rclpy
    from rclpy.qos import QoSProfile, ReliabilityPolicy
    from sensor_msgs.msg import Image
    custom = [(serial, topic) for serial, topic, source in zip(serials, topics, sources) if source is None]
    node = None
    if custom:
        rclpy.init()
        node = rclpy.create_node('mccs_calibration_live')
    stop = False
    last = {}
    received = {}

    def stopping(*_):
        nonlocal stop
        stop = True

    signal.signal(signal.SIGTERM, stopping)
    signal.signal(signal.SIGINT, stopping)

    def receive(serial, message):
        now = time.monotonic()
        if now - last.get(serial, 0) < 0.4:
            return
        last[serial] = now
        if message.encoding != 'rgb8' or not message.width or not message.height or \
                message.step < message.width * 3 or len(message.data) < message.step * message.height:
            received[serial] = {'error': 'Expected complete RGB8 images'}
            return
        rgb = np.ndarray((message.height, message.width, 3), np.uint8, buffer=message.data,
                         strides=(message.step, 3, 1))
        scale = min(1.0, 480 / message.width, 360 / message.height)
        small = cv2.resize(rgb, (max(1, round(message.width * scale)), max(1, round(message.height * scale))),
                           interpolation=cv2.INTER_AREA)
        temporary = output / f'cam{serial}.tmp.jpg'
        if not cv2.imwrite(str(temporary), cv2.cvtColor(small, cv2.COLOR_RGB2BGR), [cv2.IMWRITE_JPEG_QUALITY, 75]):
            raise ValueError('Cannot write calibration preview')
        temporary.replace(output / f'cam{serial}.jpg')
        received[serial] = {'width': message.width, 'height': message.height, 'receivedAt': time.time(), 'error': ''}

    subscriptions = {}
    policy = os.getenv('ROS_IMAGE_RELIABILITY', 'auto') or 'auto'
    if policy not in ('auto', 'reliable', 'best_effort'):
        raise ValueError('ROS_IMAGE_RELIABILITY must be auto, reliable or best_effort')

    def refresh_subscriptions():
        for serial, topic in custom:
            offers = node.get_publishers_info_by_topic(topic)
            if policy == 'auto' and not offers:
                continue
            reliable = policy == 'reliable' or (policy == 'auto' and bool(offers) and
                       all(offer.qos_profile.reliability == ReliabilityPolicy.RELIABLE for offer in offers))
            previous = subscriptions.get(serial)
            if previous and previous[0] == reliable:
                continue
            if previous:
                node.destroy_subscription(previous[1])
            subscription = node.create_subscription(Image, topic,
                lambda message, serial=serial: receive(serial, message), QoSProfile(depth=1,
                    reliability=ReliabilityPolicy.RELIABLE if reliable else ReliabilityPolicy.BEST_EFFORT))
            subscriptions[serial] = (reliable, subscription)

    if custom:
        refresh_subscriptions()
        subscription_timer = node.create_timer(0.5, refresh_subscriptions)

    def fetch_preview(serial, source):
        # Reuse the native streamer's single full-resolution subscription. Polling
        # a JPEG never adds another raw-image DDS reader to the configured rig.
        while not stop:
            begun = time.monotonic()
            try:
                with urlopen(source, timeout=1) as response:
                    data = response.read()
                    width, height = int(response.headers['X-Image-Width']), int(response.headers['X-Image-Height'])
                    age = float(response.headers['X-Image-Age-Ms']) / 1000
                temporary = output / f'cam{serial}.tmp.jpg'
                temporary.write_bytes(data)
                temporary.replace(output / f'cam{serial}.jpg')
                received[serial] = {'width': width, 'height': height, 'receivedAt': time.time() - age, 'error': ''}
            except Exception as reason:
                previous = received.get(serial, {})
                received[serial] = {**previous, 'error': f'Live preview unavailable: {reason}'}
            time.sleep(max(0.01, 0.4 - (time.monotonic() - begun)))

    preview_threads = [threading.Thread(target=fetch_preview, args=(serial, source), daemon=True)
                       for serial, source in zip(serials, sources) if source is not None]
    for thread in preview_threads:
        thread.start()
    offline_timeout = float(os.getenv('STREAMER_TIMEOUT_SEC', '3'))
    coverage_snapshot = {'images': None, 'cameras': {}, 'error': ''}

    def analyze():
        nonlocal coverage_snapshot
        while not stop:
            try:
                control = json.loads((output / 'control.json').read_text())
                tracker.update(control.get('images'))
                coverage_snapshot = {'images': str(tracker.directory) if tracker.directory else None,
                                     'cameras': {serial: tracker.summary(serial) for serial in serials}, 'error': ''}
            except FileNotFoundError:
                pass
            except Exception as reason:
                coverage_snapshot = {**coverage_snapshot, 'error': str(reason)}
            time.sleep(0.1)

    analyzer = threading.Thread(target=analyze, daemon=True)
    analyzer.start()
    next_update = 0
    try:
        while not stop and (node is None or rclpy.ok()):
            if node is not None:
                rclpy.spin_once(node, timeout_sec=0.02)
            else:
                time.sleep(0.02)
            if time.monotonic() < next_update:
                continue
            next_update = time.monotonic() + 0.4
            coverage_state = coverage_snapshot
            cameras = []
            for serial, topic in zip(serials, topics):
                current = received.get(serial, {})
                cameras.append({'serial': serial, 'topic': topic, **current,
                    'online': time.time() - current.get('receivedAt', 0) < offline_timeout,
                    'coverage': coverage_state['cameras'].get(serial)})
            atomic_json(output / 'summary.json', {'cameras': cameras, 'error': coverage_state['error'], 'images': coverage_state['images']})
    finally:
        stop = True
        analyzer.join(timeout=2)
        for thread in preview_threads:
            thread.join(timeout=2)
        if node is not None:
            node.destroy_node()
            rclpy.shutdown()


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps({'event': 'error', 'error': f'Calibration live view failed: {error}'}), flush=True)
        raise SystemExit(1)
