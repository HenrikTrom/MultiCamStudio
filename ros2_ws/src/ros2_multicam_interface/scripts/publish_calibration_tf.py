#!/usr/bin/env python3
"""Publish validated MCCS camera poses on /tf, relative to the main optical frame."""
import argparse
from dataclasses import dataclass
import json
import math
import os
from pathlib import Path
import re
import signal
import sys

import numpy as np


@dataclass(frozen=True)
class CameraTransform:
    parent: str
    child: str
    translation: tuple
    rotation: tuple  # ROS quaternion order: x, y, z, w.


def quaternion(rotation):
    """Convert a proper rotation matrix, including rotations near 180 degrees."""
    trace = float(np.trace(rotation))
    if trace > 0:
        scale = math.sqrt(trace + 1) * 2
        values = [(rotation[2, 1] - rotation[1, 2]) / scale,
                  (rotation[0, 2] - rotation[2, 0]) / scale,
                  (rotation[1, 0] - rotation[0, 1]) / scale, scale / 4]
    else:
        axis = int(np.argmax(np.diag(rotation)))
        other, last = (axis + 1) % 3, (axis + 2) % 3
        scale = math.sqrt(1 + rotation[axis, axis] - rotation[other, other] - rotation[last, last]) * 2
        values = [0., 0., 0., 0.]
        values[axis] = scale / 4
        values[other] = (rotation[other, axis] + rotation[axis, other]) / scale
        values[last] = (rotation[last, axis] + rotation[axis, last]) / scale
        values[3] = (rotation[last, other] - rotation[other, last]) / scale
    values = np.asarray(values, dtype=float)
    values /= np.linalg.norm(values)
    if values[3] < 0:
        values = -values
    return tuple(float(value) for value in values)


def load_transforms(settings, calibration, translation_scale=.001, prefix='camera_'):
    if not math.isfinite(translation_scale) or translation_scale <= 0:
        raise ValueError('CALIBRATION_TF_TRANSLATION_SCALE must be positive and finite')
    if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*', prefix):
        raise ValueError('CALIBRATION_TF_FRAME_PREFIX must start with a letter and contain only letters, digits or underscores')
    serials = settings.get('serial_numbers')
    if (not isinstance(serials, list) or len(serials) < 2 or
            any(not isinstance(sn, str) or not re.fullmatch(r'[A-Za-z0-9_]+', sn) for sn in serials) or
            len(set(serials)) != len(serials)):
        raise ValueError('Expected at least two unique configured camera IDs')
    main = settings.get('main_cam_serial')
    if main not in serials:
        raise ValueError('main_cam_serial must identify a configured camera')
    poses = {}
    for camera in calibration.get('CAMERAS', []):
        serial = camera['SerialNumber']
        if serial in poses:
            raise ValueError('Duplicate camera in calibration: ' + serial)
        pose = np.asarray(camera['Extrinsic'], dtype=float).reshape(4, 4)
        rotation = pose[:3, :3]
        if (not np.isfinite(pose).all() or not np.allclose(pose[3], [0, 0, 0, 1], atol=1e-6) or
                not np.allclose(rotation @ rotation.T, np.eye(3), atol=1e-3) or
                not np.isclose(np.linalg.det(rotation), 1., atol=1e-3)):
            raise ValueError('Invalid rigid camera pose for ' + serial)
        poses[serial] = pose
    if set(poses) != set(serials):
        raise ValueError('Calibration must contain exactly the configured cameras')
    transforms = []
    for serial in serials:
        if serial == main:
            continue
        # Extrinsic is world -> camera. TF needs child-camera coordinates ->
        # main-camera coordinates, even when the main extrinsic is not identity.
        inverse = np.eye(4)
        inverse[:3, :3] = poses[serial][:3, :3].T
        inverse[:3, 3] = -inverse[:3, :3] @ poses[serial][:3, 3]
        relative = poses[main] @ inverse
        translation = relative[:3, 3] * translation_scale
        if not np.isfinite(relative).all() or not np.isfinite(translation).all():
            raise ValueError('Camera transform overflowed during reference/unit conversion: ' + serial)
        transforms.append(CameraTransform(
            prefix + main + '_optical_frame', prefix + serial + '_optical_frame',
            tuple(float(value) for value in translation),
            quaternion(relative[:3, :3])))
    return transforms


def latest_calibration(data_root):
    index = json.loads((Path(data_root) / 'calibration/latest.json').read_text())
    if index.get('tf_allowed') is False:
        raise ValueError('Transform publication is blocked after failed quick validation')
    path = index.get('calibration')
    if not path or not Path(path).is_file():
        raise ValueError('No published calibration is available')
    return Path(path)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--settings-file', default=os.getenv('CAMERA_CALIBRATION_FILE',
                        '/home/docker/workspace/cfg/CameraCalibrationSettings.json'))
    parser.add_argument('--calibration-file', help='Defaults to CALIBRATION_DATA/calibration/latest.json')
    parser.add_argument('--translation-scale', type=float, default=os.getenv('CALIBRATION_TF_TRANSLATION_SCALE', '.001'))
    parser.add_argument('--frame-prefix', default=os.getenv('CALIBRATION_TF_FRAME_PREFIX', 'camera_'))
    parser.add_argument('--rate', type=float, default=os.getenv('CALIBRATION_TF_RATE_HZ', '10'))
    # Keep --help usable during runtime checks, before importing ROS modules.
    if '--help' in sys.argv[1:]:
        parser.parse_args()
    import rclpy
    from rclpy.executors import ExternalShutdownException
    from rclpy.node import Node
    from rclpy.signals import SignalHandlerOptions
    from rclpy.utilities import remove_ros_args
    from geometry_msgs.msg import TransformStamped
    from tf2_ros import TransformBroadcaster

    args = parser.parse_args(remove_ros_args(sys.argv)[1:])
    if not math.isfinite(args.rate) or not .1 <= args.rate <= 100:
        raise ValueError('CALIBRATION_TF_RATE_HZ must be between 0.1 and 100 Hz')
    path = Path(args.calibration_file) if args.calibration_file else latest_calibration(
        os.getenv('CALIBRATION_DATA', '/home/docker/workspace/data'))
    transforms = load_transforms(json.loads(Path(args.settings_file).read_text()),
                                 json.loads(path.read_text()), args.translation_scale, args.frame_prefix)

    class Publisher(Node):
        def __init__(self):
            super().__init__('mccs_calibration_tf')
            self.broadcaster = TransformBroadcaster(self)
            self.messages = []
            for transform in transforms:
                message = TransformStamped()
                message.header.frame_id, message.child_frame_id = transform.parent, transform.child
                (message.transform.translation.x, message.transform.translation.y,
                 message.transform.translation.z) = transform.translation
                (message.transform.rotation.x, message.transform.rotation.y,
                 message.transform.rotation.z, message.transform.rotation.w) = transform.rotation
                self.messages.append(message)
            self.timer = self.create_timer(1 / args.rate, self.publish)
            self.publish()

        def publish(self):
            stamp = self.get_clock().now().to_msg()
            for message in self.messages:
                message.header.stamp = stamp
            self.broadcaster.sendTransform(self.messages)

    # Stop spinning before destroying the ROS context. The default asynchronous
    # SIGTERM shutdown can otherwise invalidate an in-progress TF timer/wait set.
    stopping = False
    def request_stop(_signum, _frame):
        nonlocal stopping
        stopping = True
    previous_handlers = {sig: signal.signal(sig, request_stop) for sig in (signal.SIGINT, signal.SIGTERM)}
    node = None
    try:
        rclpy.init(signal_handler_options=SignalHandlerOptions.NO)
        node = Publisher()
        print(json.dumps({'event': 'ready', 'calibration': str(path), 'transforms': len(transforms),
                          'parent': transforms[0].parent, 'rate_hz': args.rate}), flush=True)
        while not stopping and rclpy.ok():
            rclpy.spin_once(node, timeout_sec=.1)
    except (KeyboardInterrupt, ExternalShutdownException):
        pass
    finally:
        if node is not None:
            node.destroy_node()
        if rclpy.ok():
            rclpy.shutdown()
        for sig, handler in previous_handlers.items():
            signal.signal(sig, handler)
    return 0


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:
        print(json.dumps({'event': 'error', 'error': str(error)}), flush=True)
        sys.exit(1)
