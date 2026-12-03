#!/usr/bin/env python3
"""ROS integration tests for timestamp matching, one-shot frames and calibration PNG capture."""
import json
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import threading
import time
import cv2
import numpy as np
import rclpy
from rclpy.qos import qos_profile_sensor_data
from sensor_msgs.msg import Image

BIN = Path('/opt/mccs/ros2/lib/ros2_multicam_interface')
EXECUTABLE = Path(os.environ.get('ROS_CALIBRATION_RECORDER_EXECUTABLE', str(BIN / 'calibration_tab_ros2_image_recorder')))
IDS = ['101', '202', '303']


def run_case(root, name, *, calibration=True, mismatch=False, zero=False, unsynchronized=False,
             manual_stop=False, stall=False, odd=False, interval_ms=10, source_period_ns=40_000_000,
             frame_count=3, use_json=True, validation=False, startup_delay_frames=0, duplicate=False, explicit_topics=False):
    prefix = f'/mccs_record_test_{os.getpid()}/{name}/camera_'
    node = rclpy.create_node('mccs_record_test_' + name)
    publishers = [node.create_publisher(Image, prefix + sn, qos_profile_sensor_data) for sn in IDS]
    stop = threading.Event()
    missing = threading.Event()
    epoch = time.time_ns()
    def pixels(width, height, camera, sequence):
        y, x = np.indices((height, width))
        return np.stack([(x + sequence + camera * 17) % 256,
                         (y * 3 + sequence * 7) % 256,
                         (x + y * 5 + camera * 23) % 256], axis=2).astype(np.uint8)
    def publish():
        sequence = 0
        while not stop.is_set():
            for index, publisher in enumerate(publishers):
                if index == 2 and (missing.is_set() or sequence % 4 == 0 or sequence < startup_delay_frames):
                    continue
                message = Image()
                message.width = 162 if mismatch and index == 2 else 161 if odd else 160
                message.height = 121 if odd else 120
                message.step = message.width * 3 + 16
                message.encoding = 'rgb8'
                timestamp = 0 if zero else epoch + sequence * source_period_ns + index * (10_000_000 if unsynchronized else 1_000_000)
                message.header.stamp.sec, message.header.stamp.nanosec = divmod(timestamp, 1_000_000_000)
                padded = np.zeros((message.height, message.step), dtype=np.uint8)
                padded[:, :message.width * 3] = pixels(message.width, message.height, index, sequence).reshape(message.height, message.width * 3)
                message.data = padded.tobytes()
                publisher.publish(message)
                if duplicate:
                    stop.wait(0.003)
                    publisher.publish(message)
            sequence += 1
            stop.wait(0.04)
    config = root / (name + '.json')
    target = 100 if manual_stop or stall else frame_count
    settings = {'serial_numbers': IDS, 'main_cam_serial': IDS[0]}
    if explicit_topics:
        settings['image_topics'] = [prefix + sn for sn in IDS]
    if use_json:
        settings.update(calibration_capture_frames=target, calibration_capture_interval_ms=interval_ms)
    config.write_text(json.dumps(settings))
    output = root / name
    environment = {**os.environ, 'ROS_IMAGE_TOPIC_TEMPLATE': prefix + '{serial}',
        # Conflicting environment values must not override the JSON file.
        'CALIBRATION_CAPTURE_FRAMES': '999' if use_json else str(target),
        'CALIBRATION_CAPTURE_INTERVAL_MS': '60000' if use_json else str(interval_ms),
        'RECORD_SYNC_TOLERANCE_MS': '3', 'RECORD_START_TIMEOUT_SEC': '2', 'RECORD_STALL_TIMEOUT_SEC': '1'}
    if explicit_topics:
        environment['ROS_IMAGE_TOPIC_TEMPLATE'] = '/unused/camera_{serial}/image_raw'
    executable = EXECUTABLE
    command = [str(executable), *([] if calibration else ['--frame']), str(config), str(output)]
    if validation:
        helper = str(Path(__file__).resolve().parents[1] / 'scripts')
        code = ("import json,sys;from pathlib import Path;sys.path.insert(0," + repr(helper) + ");"
                "from ros_images import capture_synchronized;"
                "images,stamps=capture_synchronized(json.loads(Path(sys.argv[1]).read_text()),timeout=2,tolerance_ms=3,output=sys.argv[2]);"
                "print('Validated native capture:',len(images),max(stamps)-min(stamps))")
        command = [sys.executable, '-c', code, str(config), str(output)]
    thread = threading.Thread(target=publish)
    log_path = root / (name + '.log')
    with log_path.open('w') as log:
        process = subprocess.Popen(command, env=environment, stdout=log, stderr=log)
        thread.start()
        try:
            if manual_stop or stall:
                deadline = time.monotonic() + 8
                while '"event":"progress"' not in log_path.read_text():
                    assert time.monotonic() < deadline and process.poll() is None, log_path.read_text()
                    time.sleep(0.05)
                if stall:
                    missing.set()
                else:
                    time.sleep(0.3)
                    process.send_signal(signal.SIGTERM)
            code = process.wait(timeout=12)
        finally:
            stop.set(); thread.join()
            if process.poll() is None:
                process.kill(); process.wait()
            node.destroy_node()
    assert output.exists(), log_path.read_text()
    manifest = json.loads((output / 'session.json').read_text())
    failure = mismatch or zero or unsynchronized or stall or (calibration and manual_stop)
    assert code == int(failure), (manifest, log_path.read_text())
    assert manifest['status'] == ('failed' if failure else 'complete'), manifest
    reasons = manifest['frame_discard_reasons']
    for index in range(len(IDS)):
        assert manifest['dropped_frames'][index] == sum(reasons[key][index] for key in
            ['unmatched_timestamps', 'queue_overflow', 'duplicate_timestamps'])
        assert reasons['unmatched_before_first_capture'][index] <= reasons['unmatched_timestamps'][index]
    if startup_delay_frames:
        assert any(reasons['unmatched_before_first_capture']), manifest
    if duplicate:
        assert any(reasons['duplicate_timestamps']), manifest
    if mismatch or zero or unsynchronized:
        assert manifest['frames'] == 0 and not list(output.glob('*.mp4')), manifest
        return
    rows = [json.loads(line) for line in (output / 'frame_timestamps.jsonl').read_text().splitlines()]
    assert len(rows) == manifest['frames'] and len(rows) > 0
    assert all(row['skew_ns'] == 2_000_000 for row in rows)
    assert all(row['source_timestamps_ns'][2] - row['source_timestamps_ns'][0] == 2_000_000 for row in rows)
    assert all((row['source_timestamps_ns'][0] - epoch) // source_period_ns % 4 != 0 for row in rows)
    assert len({row['source_timestamps_ns'][0] for row in rows}) == len(rows)
    assert manifest['capture_format'] == 'png' and manifest['calibration_capture'] == calibration
    assert manifest['target_frames'] == (target if calibration else 1)
    assert manifest['capture_interval_ns'] == (max(500, interval_ms) * 1_000_000 if calibration else 0)
    if calibration:
        for previous, current in zip(rows, rows[1:]):
            assert current['capture_elapsed_ns'] - previous['capture_elapsed_ns'] >= manifest['capture_interval_ns']
            for old, new in zip(previous['source_timestamps_ns'], current['source_timestamps_ns']):
                assert new - old >= manifest['capture_interval_ns'], (previous, current)
    for index in range(len(IDS)):
        assert manifest['received_frames'][index] == (len(rows) + manifest['dropped_frames'][index] +
            manifest['capture_interval_skipped_frames'][index] + manifest['unused_buffered_frames'][index]), manifest
    assert not list(output.rglob('*.mp4')) and not list(output.rglob('*.tmp.png'))
    images = output / 'images' if calibration else output
    assert Path(manifest['image_directory']) == images
    assert len(list(images.glob('*.png'))) == len(rows) * len(IDS)
    if not manual_stop and not stall: assert len(rows) == (frame_count if calibration else 1)
    for camera, sn in enumerate(IDS):
        for index, row in enumerate(rows, 1):
            name = f'cam{sn}-{index:04d}.png' if calibration else f'cam{sn}.png'
            image = cv2.imread(str(images / name))
            sequence = (row['source_timestamps_ns'][camera] - epoch - camera * 1_000_000) // source_period_ns
            expected = pixels(manifest['width'], manifest['height'], camera, sequence)[:, :, ::-1]
            assert image is not None and np.array_equal(image, expected), (sn, index)


def main():
    rclpy.init()
    try:
        with tempfile.TemporaryDirectory(prefix='mccs-recorder-') as temporary:
            root = Path(temporary)
            for name, options in [('capture', {}), ('capture_odd', {'odd': True}),
                    ('capture_minimum', {'interval_ms': 500}), ('capture_slower', {'interval_ms': 700}),
                    ('capture_custom_count', {'frame_count': 5, 'interval_ms': 600}),
                    ('capture_legacy', {'use_json': False, 'interval_ms': 500}),
                    ('capture_replay', {'source_period_ns': 400_000_000}),
                    ('resolution', {'mismatch': True}), ('zero', {'zero': True}),
                    ('skew', {'unsynchronized': True}), ('stop', {'manual_stop': True}),
                    ('stall', {'stall': True}), ('frame', {'calibration': False}),
                    ('frame_odd', {'calibration': False, 'odd': True}),
                    ('frame_startup', {'calibration': False, 'startup_delay_frames': 20}),
                    ('frame_duplicates', {'calibration': False, 'duplicate': True}),
                    ('validation_frame', {'calibration': False, 'validation': True}),
                    ('validation_skew', {'calibration': False, 'validation': True, 'unsynchronized': True}),
                    ('frame_explicit_topics', {'calibration': False, 'explicit_topics': True}),
                    ('validation_explicit_topics', {'calibration': False, 'validation': True, 'explicit_topics': True})]:
                run_case(root, name, **options)
                print('PASS:', name, flush=True)
            capture = root / 'capture'
            original = {path: path.read_bytes() for path in capture.rglob('*') if path.is_file()}
            repeated = subprocess.run([str(EXECUTABLE),
                                       str(root / 'capture.json'), str(capture)], capture_output=True, timeout=10)
            assert repeated.returncode != 0
            assert all(path.read_bytes() == content for path, content in original.items())
            print('PASS: existing PNG capture is never overwritten', flush=True)
            for key, values in [('calibration_capture_frames', [2, 1.5, '5', 1000]),
                                ('calibration_capture_interval_ms', [0, None, '500', 60001])]:
                for index, value in enumerate(values):
                    settings = {'serial_numbers': IDS, 'calibration_capture_frames': 3,
                                'calibration_capture_interval_ms': 500, key: value}
                    config = root / 'invalid.json'
                    config.write_text(json.dumps(settings))
                    output = root / f'invalid-{key}-{index}'
                    result = subprocess.run([str(EXECUTABLE), str(config), str(output)],
                                            capture_output=True, text=True, timeout=10)
                    assert result.returncode != 0 and key in result.stdout, result.stdout
                    assert not output.exists()
            print('PASS: invalid JSON capture settings fail before recording', flush=True)
    finally:
        rclpy.shutdown()


if __name__ == '__main__':
    main()
