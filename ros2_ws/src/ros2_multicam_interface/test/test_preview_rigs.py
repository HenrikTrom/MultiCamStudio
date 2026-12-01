#!/usr/bin/env python3
"""25 MP RGB8 overview/native ROI over real ROS and fMP4, without cameras/GPU."""
import http.client
import json
import os
from pathlib import Path
import socket
import struct
import subprocess
import tempfile
import threading
import time
import urllib.request

import rclpy
from rclpy.qos import QoSProfile, ReliabilityPolicy
from sensor_msgs.msg import Image

EXECUTABLE = os.environ.get('STREAMER_EXECUTABLE', '/opt/mccs/ros2/lib/ros2_multicam_interface/camera_tab_ros2_web_streamer')


def run():
    rclpy.init()
    node = rclpy.create_node('mccs_large_rig_test')
    topic = f'/mccs_rig_{os.getpid()}/camera_test/image_raw'
    publisher = node.create_publisher(Image, topic, QoSProfile(depth=1, reliability=ReliabilityPolicy.BEST_EFFORT))
    image = Image()
    image.width = image.height = 5064
    image.encoding = 'rgb8'
    image.step = 5064 * 3
    image.data = (bytes([255, 0, 0]) * 2532 + bytes([0, 0, 255]) * 2532) * 5064
    stop = threading.Event()
    pause = threading.Event()
    def publish():
        while not stop.is_set():
            if pause.is_set():
                stop.wait(.05); continue
            image.header.stamp = node.get_clock().now().to_msg()
            publisher.publish(image)
            stop.wait(.5)
    worker = threading.Thread(target=publish)
    with tempfile.TemporaryDirectory(prefix='mccs-rig-') as temporary:
        folder = Path(temporary)
        (folder / 'settings.json').write_text(json.dumps({'serial_numbers': ['test']}))
        with socket.socket() as sock:
            sock.bind(('127.0.0.1', 0)); port = sock.getsockname()[1]
        env = {**os.environ, 'CAMERA_CALIBRATION_FILE': str(folder / 'settings.json'),
               'STREAMER_PORT': str(port), 'STREAMER_ENCODER': 'libx264',
               'ROS_IMAGE_TOPIC_TEMPLATE': topic.replace('test/image_raw', '{serial}/image_raw')}
        with (folder / 'log').open('w+') as log:
            process = subprocess.Popen([EXECUTABLE], env=env, stdout=log, stderr=log)
            worker.start()
            connection = None
            def status():
                with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/cameras', timeout=3) as response:
                    return json.load(response)['cameras'][0]
            def wait(check, timeout=30):
                deadline = time.monotonic() + timeout
                while time.monotonic() < deadline:
                    assert process.poll() is None, 'Streamer exited'
                    try:
                        if check(): return
                    except OSError: pass
                    time.sleep(.1)
                raise AssertionError('Timed out waiting for preview state')
            def exact(response, size):
                data = bytearray()
                while len(data) < size:
                    chunk = response.read(size - len(data))
                    assert chunk, 'Unexpected stream end'
                    data.extend(chunk)
                return bytes(data)
            def record(response):
                flags, size, timestamp = struct.unpack('>BIQ', exact(response, 13))
                return flags, timestamp, exact(response, size)
            def probe(video):
                path = folder / 'preview.mp4'; path.write_bytes(video)
                return json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries',
                    'stream=width,height', '-of', 'json', str(path)]))['streams'][0], path
            try:
                wait(lambda: status()['ready'])
                assert status()['width'] == 5064 and status()['height'] == 5064
                assert status()['encoded_frames'] == 0, 'No viewer must mean no encoding'
                # Overview encodes every source region, scaled to 720 square.
                connection = http.client.HTTPConnection('127.0.0.1', port, timeout=15)
                connection.request('GET', '/api/cameras/0/stream')
                response = connection.getresponse(); assert response.status == 200
                video = bytearray()
                for _ in range(3): video.extend(record(response)[2])
                dimensions, _ = probe(video)
                assert dimensions == {'width': 720, 'height': 720}, dimensions
                response.close(); connection.close(); connection = None
                wait(lambda: status()['viewers'] == 0)
                before = status()['encoded_frames']; time.sleep(1)
                assert status()['encoded_frames'] == before, 'Disconnected viewers must release the encoder'
                # One persistent detail connection: move native ROI from red to blue.
                connection = http.client.HTTPConnection('127.0.0.1', port, timeout=15)
                connection.request('GET', '/api/cameras/0/stream?view=detail&session=rig-test&x=0&y=0.5&zoom=4.688888889&width=320&height=240')
                response = connection.getresponse(); assert response.status == 200
                video = bytearray()
                flags, _, payload = record(response); assert flags == 1; video.extend(payload)
                flags, last_time, payload = record(response); assert flags & 2; video.extend(payload)
                dimensions, path = probe(video)
                assert dimensions == {'width': 1920, 'height': 1080}, dimensions
                def last_pixel():
                    output = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(path),
                        '-vf', 'crop=1080:1080:420:0,scale=1:1', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'])
                    return output[-3:]
                pixel = last_pixel(); assert pixel[0] > 220 and pixel[2] < 30, tuple(pixel)
                wait(lambda: status()['last_image_age_ms'] < 200)
                pause.set()
                time.sleep(2.2)
                assert status()['online'] and status()['preview_active'], 'Detail stays active until the three-second timeout'
                time.sleep(1.3)
                assert not status()['online'] and not status()['preview_active']
                pause.clear()
                for _ in range(2):
                    flags, timestamp, payload = record(response)
                    assert flags != 1 and timestamp > last_time
                    last_time = timestamp; video.extend(payload)
                request = urllib.request.Request(f'http://127.0.0.1:{port}/api/cameras/0/roi?session=rig-test&x=1&y=0.5&zoom=4.688888889', method='POST')
                with urllib.request.urlopen(request, timeout=3) as update: assert json.load(update)['updated']
                for _ in range(4):
                    flags, timestamp, payload = record(response)
                    assert flags != 1 and timestamp > last_time, 'Panning must keep one continuous MP4 session'
                    last_time = timestamp; video.extend(payload)
                _, path = probe(video)
                pixel = last_pixel(); assert pixel[2] > 220 and pixel[0] < 30, tuple(pixel)
                for zoom in (1, 2.5, 4.688888889):
                    request = urllib.request.Request(f'http://127.0.0.1:{port}/api/cameras/0/roi?session=rig-test&x=0.5&y=0.5&zoom={zoom}', method='POST')
                    with urllib.request.urlopen(request, timeout=3) as update: assert json.load(update)['updated']
                    for _ in range(3):
                        flags, timestamp, payload = record(response)
                        assert flags != 1 and timestamp > last_time
                        last_time = timestamp; video.extend(payload)
                    dimensions, _ = probe(video)
                    assert dimensions == {'width': 1920, 'height': 1080}, (zoom, dimensions)
                assert publisher.get_subscription_count() == 1, 'ROI must share the original ROS subscription'
                assert status()['detail_viewers'] == 1
                # Preview size/ROI must not affect the simultaneous PNG path.
                recorder = str(Path(EXECUTABLE).with_name('calibration_tab_ros2_image_recorder'))
                capture = subprocess.run([recorder, '--frame', str(folder / 'settings.json'), str(folder / 'frame')],
                    env=env, capture_output=True, text=True, timeout=30)
                assert capture.returncode == 0, (capture.stdout, capture.stderr)
                png = folder / 'frame' / 'camtest.png'
                dimensions = json.loads(subprocess.check_output(['ffprobe', '-v', 'error', '-show_entries',
                    'stream=width,height', '-of', 'json', str(png)]))['streams'][0]
                assert dimensions == {'width': 5064, 'height': 5064}, dimensions
                for x, expected in [(100, bytes([255, 0, 0])), (4000, bytes([0, 0, 255]))]:
                    pixels = subprocess.check_output(['ffmpeg', '-v', 'error', '-i', str(png), '-vf',
                        f'crop=2:2:{x}:100', '-pix_fmt', 'rgb24', '-f', 'rawvideo', 'pipe:1'])
                    assert pixels == expected * 4, 'PNG pixels must retain original RGB8 values'
                response.close(); connection.close(); connection = None
                wait(lambda: status()['detail_viewers'] == 0)
                process.terminate(); assert process.wait(timeout=8) == 0
                log.seek(0); output = log.read()
                assert 'out of range' not in output and 'pts has no value' not in output, output
                print('PASS: 5064-square RGB8, bounded overview, no-viewer idle, native ROI colors, live pan without reconnect, stop/start, one ROS reader, full-resolution lossless PNG, viewer cleanup')
                if os.environ.get('TEST_UNAVAILABLE_NVENC') == '1':
                    # Run without GPU device mounts. A failed initialization
                    # must not poison the shared input channel for later views.
                    process = subprocess.Popen([EXECUTABLE], env={**env, 'STREAMER_ENCODER': 'h264_nvenc'}, stdout=log, stderr=log)
                    wait(lambda: status()['ready'])
                    for _ in range(2):
                        try:
                            with urllib.request.urlopen(f'http://127.0.0.1:{port}/api/cameras/0/stream', timeout=5) as failed:
                                raise AssertionError('This test requires an isolated container without GPU devices')
                        except urllib.error.HTTPError as error:
                            assert error.code == 503
                        snapshot = status()
                        assert snapshot['ready'] and not snapshot['error'] and snapshot['encoder_error'], snapshot
                    process.terminate(); assert process.wait(timeout=8) == 0
                    print('PASS: unavailable NVENC can be retried without disabling the source camera')
            except BaseException:
                log.seek(0); print(log.read()); raise
            finally:
                if connection: connection.close()
                stop.set(); worker.join(timeout=10)
                if process.poll() is None:
                    process.kill(); process.wait()
    node.destroy_node(); rclpy.shutdown()


if __name__ == '__main__': run()
