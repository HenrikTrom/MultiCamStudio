#!/usr/bin/env python3
"""Camera-pose math and optional ROS /tf integration without physical cameras."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest

import numpy as np

SOURCE = Path(__file__).resolve().parents[1] / 'scripts/publish_calibration_tf.py'
SCRIPT = Path(os.getenv('ROS_CALIBRATION_TF_SCRIPT', str(SOURCE if SOURCE.exists() else
              Path('/opt/mccs/ros2/lib/ros2_multicam_interface/publish_calibration_tf.py'))))
sys.path.insert(0, str(SCRIPT.parent))
from publish_calibration_tf import load_transforms, quaternion, latest_calibration


def fixture(distance=1000.):
    settings = {'serial_numbers': ['101', '202'], 'main_cam_serial': '101'}
    main = np.eye(4)
    main[:3, :3] = [[0, -1, 0], [1, 0, 0], [0, 0, 1]]
    main[:3, 3] = [123, 456, 789]
    child_in_main = np.eye(4)
    child_in_main[0, 3] = distance
    child = np.linalg.inv(child_in_main) @ main
    calibration = {'CAMERAS': [{'SerialNumber': sn, 'Extrinsic': pose.flatten().tolist()}
                             for sn, pose in zip(settings['serial_numbers'], [main, child])]}
    return settings, calibration


class TransformMath(unittest.TestCase):
    def test_multiple_cameras_and_relative_rotation(self):
        settings, calibration = fixture()
        settings['serial_numbers'].append('303')
        main = np.asarray(calibration['CAMERAS'][0]['Extrinsic']).reshape(4, 4)
        relative = np.eye(4)
        relative[:3, :3] = [[1, 0, 0], [0, 0, -1], [0, 1, 0]]
        relative[:3, 3] = [0, 2000, 0]
        pose = np.linalg.inv(relative) @ main
        calibration['CAMERAS'].append({'SerialNumber': '303', 'Extrinsic': pose.flatten().tolist()})
        transforms = load_transforms(settings, calibration)
        self.assertEqual(len(transforms), 2)
        self.assertEqual(transforms[1].child, 'camera_303_optical_frame')
        np.testing.assert_allclose(transforms[1].translation, [0, 2, 0], atol=1e-12)
        np.testing.assert_allclose(transforms[1].rotation, [2 ** -.5, 0, 0, 2 ** -.5], atol=1e-12)

    def test_reference_direction_and_units(self):
        settings, calibration = fixture()
        transform, = load_transforms(settings, calibration)
        self.assertEqual(transform.parent, 'camera_101_optical_frame')
        self.assertEqual(transform.child, 'camera_202_optical_frame')
        np.testing.assert_allclose(transform.translation, [1, 0, 0], atol=1e-12)
        np.testing.assert_allclose(transform.rotation, [0, 0, 0, 1], atol=1e-12)
        settings['main_cam_serial'] = '202'
        reverse, = load_transforms(settings, calibration, translation_scale=1, prefix='rig_')
        self.assertEqual(reverse.parent, 'rig_202_optical_frame')
        np.testing.assert_allclose(reverse.translation, [-1000, 0, 0], atol=1e-12)

    def test_quaternions_at_half_turns(self):
        for axis in range(3):
            rotation = -np.eye(3)
            rotation[axis, axis] = 1
            expected = np.zeros(4)
            expected[axis] = 1
            np.testing.assert_allclose(quaternion(rotation), expected, atol=1e-12)
        np.testing.assert_allclose(quaternion(np.array([[0, -1, 0], [1, 0, 0], [0, 0, 1]])),
                                   [0, 0, 2 ** -.5, 2 ** -.5], atol=1e-12)

    def test_invalid_poses_and_options(self):
        for change in ['reflection', 'nan', 'scaled', 'last_row', 'duplicate', 'missing']:
            with self.subTest(change=change):
                settings, calibration = fixture()
                pose = calibration['CAMERAS'][1]['Extrinsic']
                if change == 'reflection': pose[0:3] = [-value for value in pose[0:3]]
                elif change == 'nan': pose[3] = float('nan')
                elif change == 'scaled': pose[0] = 5
                elif change == 'last_row': pose[15] = 0
                elif change == 'duplicate': calibration['CAMERAS'].append(calibration['CAMERAS'][0])
                else: calibration['CAMERAS'].pop()
                with self.assertRaises(ValueError): load_transforms(settings, calibration)
        settings, calibration = fixture()
        for scale in [0, -1, float('inf')]:
            with self.assertRaises(ValueError): load_transforms(settings, calibration, scale)
        for prefix in ['', '/camera_', 'bad frame']:
            with self.assertRaises(ValueError): load_transforms(settings, calibration, prefix=prefix)

    def test_persistent_validation_block(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            (root / 'calibration').mkdir()
            path = root / 'pose.json'
            path.write_text('{}')
            index = root / 'calibration/latest.json'
            index.write_text(json.dumps({'calibration': str(path), 'tf_allowed': False}))
            with self.assertRaisesRegex(ValueError, 'blocked'): latest_calibration(root)
            index.write_text(json.dumps({'calibration': str(path), 'tf_allowed': True}))
            self.assertEqual(latest_calibration(root), path)


@unittest.skipUnless(os.getenv('MCCS_TEST_ROS_TF') == '1', 'Set MCCS_TEST_ROS_TF=1 in a ROS environment')
class RosPublishing(unittest.TestCase):
    def test_tf_messages_restart_and_stop(self):
        import rclpy
        from tf2_msgs.msg import TFMessage
        rclpy.init()
        node = rclpy.create_node('mccs_tf_test')
        received = []
        subscription = node.create_subscription(TFMessage, '/tf', lambda message: received.extend(message.transforms), 100)
        process = None
        try:
            with tempfile.TemporaryDirectory(prefix='mccs-tf-') as temporary:
                root = Path(temporary)
                (root / 'calibration').mkdir()
                settings, calibration = fixture()
                settings_file, calibration_file = root / 'settings.json', root / 'poses.json'
                settings_file.write_text(json.dumps(settings))
                calibration_file.write_text(json.dumps(calibration))
                index = root / 'calibration/latest.json'
                environment = {**os.environ, 'CALIBRATION_DATA': str(root), 'CALIBRATION_TF_RATE_HZ': '20'}
                command = [sys.executable, str(SCRIPT), '--settings-file', str(settings_file)]

                def wait_for(check, timeout=10):
                    deadline = time.monotonic() + timeout
                    while not check():
                        self.assertLess(time.monotonic(), deadline, 'Timed out waiting for /tf')
                        self.assertIsNone(process.poll(), 'Publisher exited unexpectedly')
                        rclpy.spin_once(node, timeout_sec=.1)

                for distance in [1000, 2000]:
                    settings, calibration = fixture(distance)
                    calibration_file.write_text(json.dumps(calibration))
                    index.write_text(json.dumps({'calibration': str(calibration_file), 'tf_allowed': True}))
                    received.clear()
                    process = subprocess.Popen(command, env=environment, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
                    wait_for(lambda: len(received) >= 4 and any(abs(t.transform.translation.x - distance / 1000) < 1e-9 for t in received))
                    valid = [t for t in received if abs(t.transform.translation.x - distance / 1000) < 1e-9]
                    self.assertTrue(all(t.header.frame_id == 'camera_101_optical_frame' and
                                        t.child_frame_id == 'camera_202_optical_frame' for t in valid))
                    stamps = [t.header.stamp.sec * 10 ** 9 + t.header.stamp.nanosec for t in valid]
                    self.assertTrue(all(a < b for a, b in zip(stamps, stamps[1:])))
                    process.terminate()
                    code = process.wait(timeout=5)
                    output = process.stdout.read()
                    process.stdout.close()
                    self.assertEqual(code, 0, output)
                    deadline = time.monotonic() + .3
                    while time.monotonic() < deadline: rclpy.spin_once(node, timeout_sec=.05)
                    count = len(received)
                    deadline = time.monotonic() + .4
                    while time.monotonic() < deadline: rclpy.spin_once(node, timeout_sec=.05)
                    self.assertEqual(len(received), count, 'Stopped publisher sent additional transforms')
                index.write_text(json.dumps({'calibration': str(calibration_file), 'tf_allowed': False}))
                blocked = subprocess.run(command, env=environment, capture_output=True, text=True, timeout=5)
                self.assertEqual(blocked.returncode, 1)
                self.assertIn('blocked', blocked.stdout)
        finally:
            if process and process.poll() is None:
                process.kill()
                process.wait()
            if process and process.stdout and not process.stdout.closed:
                process.stdout.close()
            node.destroy_subscription(subscription)
            node.destroy_node()
            rclpy.shutdown()


if __name__ == '__main__':
    unittest.main()
