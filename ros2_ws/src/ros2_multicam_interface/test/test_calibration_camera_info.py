#!/usr/bin/env python3
"""CameraInfo conversion and optional ROS publishing without camera hardware."""
import copy
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

import numpy as np

SOURCE = Path(__file__).resolve().parents[1] / 'scripts/publish_calibration_camera_info.py'
SCRIPT = Path(os.getenv('ROS_CALIBRATION_CAMERA_INFO_SCRIPT', str(SOURCE if SOURCE.exists() else
              Path('/opt/mccs/ros2/lib/ros2_multicam_interface/publish_calibration_camera_info.py'))))
sys.path.insert(0, str(SCRIPT.parent))
from publish_calibration_camera_info import load_camera_info, camera_info_topics
from calibration_publishing import latest_calibration


def fixture(focal=1000.):
    settings = {'serial_numbers': ['101', '202'], 'main_cam_serial': '101'}
    calibration = {'image_width': 2096, 'image_height': 1476, 'CAMERAS': [
        {'SerialNumber': serial, 'Intrinsic': [focal + i * 100, 0, 1000, 0, 1100, 700, 0, 0, 1],
         'Distortion': [.1, -.02, .001, -.002, .003]} for i, serial in enumerate(settings['serial_numbers'])]}
    return settings, calibration


class CameraInfoConversion(unittest.TestCase):
    def test_full_resolution_intrinsics_and_projection(self):
        settings, calibration = fixture()
        records = load_camera_info(settings, calibration)
        self.assertEqual([camera.serial for camera in records], settings['serial_numbers'])
        camera = records[0]
        self.assertEqual((camera.width, camera.height), (2096, 1476))
        self.assertEqual(camera.frame, 'camera_101_optical_frame')
        self.assertEqual(camera.model, 'plumb_bob')
        np.testing.assert_array_equal(camera.k, calibration['CAMERAS'][0]['Intrinsic'])
        np.testing.assert_array_equal(camera.d, calibration['CAMERAS'][0]['Distortion'])
        np.testing.assert_array_equal(np.asarray(camera.p).reshape(3, 4),
            [[1000, 0, 1000, 0], [0, 1100, 700, 0], [0, 0, 1, 0]])
        self.assertEqual(load_camera_info(settings, calibration, prefix='rig_')[0].frame, 'rig_101_optical_frame')

    def test_models_and_legacy_resolution(self):
        settings, calibration = fixture()
        calibration['CAMERAS'][0]['Distortion'] = [0.] * 8
        self.assertEqual(load_camera_info(settings, calibration)[0].model, 'rational_polynomial')
        calibration['CAMERAS'][0]['Distortion'] = [0.] * 4
        with self.assertRaises(ValueError): load_camera_info(settings, calibration)
        calibration['CAMERAS'][0]['distortion_model'] = 'equidistant'
        self.assertEqual(load_camera_info(settings, calibration)[0].model, 'equidistant')
        del calibration['image_width'], calibration['image_height']
        self.assertEqual(load_camera_info(settings, calibration, 'Calibration2096x1476.json')[0].width, 2096)
        with self.assertRaises(ValueError): load_camera_info(settings, calibration, 'unknown.json')

    def test_bad_calibration_is_rejected(self):
        settings, original = fixture()
        changes = [lambda c: c.update(image_width=0), lambda c: c.update(image_height=True),
                   lambda c: c.update(image_width=2096.5),
                   lambda c: c['CAMERAS'][0]['Intrinsic'].__setitem__(0, 0),
                   lambda c: c['CAMERAS'][0]['Intrinsic'].__setitem__(8, 2),
                   lambda c: c['CAMERAS'][0]['Distortion'].__setitem__(0, float('nan')),
                   lambda c: c['CAMERAS'][0].update(distortion_model='unknown'),
                   lambda c: c['CAMERAS'].append(c['CAMERAS'][0]), lambda c: c['CAMERAS'].pop()]
        for index, change in enumerate(changes):
            with self.subTest(change=index):
                calibration = copy.deepcopy(original)
                change(calibration)
                with self.assertRaises(ValueError): load_camera_info(settings, calibration)

    def test_dedicated_topics(self):
        self.assertEqual(camera_info_topics('/mccs/calibration/info/', ['101', '202']),
                         ['/mccs/calibration/info/camera_101', '/mccs/calibration/info/camera_202'])
        self.assertEqual(camera_info_topics('/custom/calibration', ['abc']), ['/custom/calibration/camera_abc'])
        for base in ['', '/', 'relative', '/bad name', '/bad//path', '/1bad']:
            with self.assertRaises(ValueError): camera_info_topics(base, ['101'])

    def test_shared_and_legacy_validation_block(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'calibration').mkdir()
            result = root / 'calibration.json'
            result.write_text('{}')
            index = root / 'calibration/latest.json'
            for flag in ['publishers_allowed', 'tf_allowed']:
                index.write_text(json.dumps({'calibration': str(result), flag: False}))
                with self.assertRaisesRegex(ValueError, 'blocked'): latest_calibration(root)


@unittest.skipUnless(os.getenv('MCCS_TEST_ROS_CAMERA_INFO') == '1', 'Set MCCS_TEST_ROS_CAMERA_INFO=1 in a ROS environment')
class RosPublishing(unittest.TestCase):
    def test_messages_custom_topics_restart_and_stop(self):
        import rclpy
        from sensor_msgs.msg import CameraInfo
        rclpy.init()
        node = rclpy.create_node('mccs_camera_info_test')
        settings, _ = fixture()
        base = f'/mccs_info_test_{os.getpid()}/metadata'
        topics = camera_info_topics(base, settings['serial_numbers'])
        received = {serial: [] for serial in settings['serial_numbers']}
        subscriptions = [node.create_subscription(CameraInfo, topic,
            lambda message, serial=serial: received[serial].append(message), 100)
            for serial, topic in zip(settings['serial_numbers'], topics)]
        process = None
        try:
            with tempfile.TemporaryDirectory(prefix='mccs-camera-info-') as temporary:
                root = Path(temporary)
                (root / 'calibration').mkdir()
                settings_file, calibration_file = root / 'settings.json', root / 'calibration.json'
                settings_file.write_text(json.dumps(settings))
                index = root / 'calibration/latest.json'
                index.write_text(json.dumps({'calibration': str(calibration_file), 'publishers_allowed': True}))
                environment = {**os.environ, 'CALIBRATION_DATA': str(root), 'CALIBRATION_CAMERA_INFO_RATE_HZ': '20',
                               'CALIBRATION_TF_FRAME_PREFIX': 'camera_'}
                command = [sys.executable, str(SCRIPT), '--settings-file', str(settings_file), '--topic-base', base]
                for focal in [1000., 1250.]:
                    _, calibration = fixture(focal)
                    calibration_file.write_text(json.dumps(calibration))
                    for values in received.values(): values.clear()
                    process = subprocess.Popen(command, env=environment, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
                    deadline = time.monotonic() + 10
                    while not all(len(received[sn]) >= 3 and received[sn][-1].k[0] == focal + i * 100
                                  for i, sn in enumerate(settings['serial_numbers'])):
                        self.assertLess(time.monotonic(), deadline, 'CameraInfo messages did not arrive')
                        if process.poll() is not None:
                            self.fail(process.stdout.read())
                        rclpy.spin_once(node, timeout_sec=.1)
                    for i, sn in enumerate(settings['serial_numbers']):
                        message = received[sn][-1]
                        self.assertEqual((message.width, message.height), (2096, 1476))
                        self.assertEqual(message.header.frame_id, 'camera_' + sn + '_optical_frame')
                        self.assertEqual(message.distortion_model, 'plumb_bob')
                        np.testing.assert_array_equal(message.d, calibration['CAMERAS'][i]['Distortion'])
                        np.testing.assert_array_equal(message.r, np.eye(3).flatten())
                        np.testing.assert_array_equal(np.asarray(message.p).reshape(3, 4)[:, :3], np.asarray(message.k).reshape(3, 3))
                        self.assertEqual((message.binning_x, message.binning_y, message.roi.width, message.roi.height), (0, 0, 0, 0))
                        stamps = [msg.header.stamp.sec * 10 ** 9 + msg.header.stamp.nanosec for msg in received[sn]]
                        self.assertTrue(all(a < b for a, b in zip(stamps, stamps[1:])))
                    self.assertEqual(node.count_publishers('/camera_101/camera_info'), 0)
                    self.assertEqual(node.count_publishers('/tf'), 0, 'Camera info must not require the TF node')
                    process.terminate()
                    code = process.wait(timeout=5)
                    output = process.stdout.read()
                    process.stdout.close()
                    self.assertEqual(code, 0, output)
                    deadline = time.monotonic() + .3
                    while time.monotonic() < deadline: rclpy.spin_once(node, timeout_sec=.05)
                    counts = [len(values) for values in received.values()]
                    deadline = time.monotonic() + .3
                    while time.monotonic() < deadline: rclpy.spin_once(node, timeout_sec=.05)
                    self.assertEqual([len(values) for values in received.values()], counts)
                index.write_text(json.dumps({'calibration': str(calibration_file), 'publishers_allowed': False}))
                blocked = subprocess.run(command, env=environment, capture_output=True, text=True, timeout=5)
                self.assertEqual(blocked.returncode, 1)
                self.assertIn('blocked', blocked.stdout)
        finally:
            if process and process.poll() is None:
                process.kill()
                process.wait()
            if process and process.stdout and not process.stdout.closed: process.stdout.close()
            for subscription in subscriptions: node.destroy_subscription(subscription)
            node.destroy_node()
            rclpy.shutdown()


if __name__ == '__main__':
    unittest.main()
