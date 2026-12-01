#!/usr/bin/env python3
"""Publish latest MCCS intrinsics as sensor_msgs/CameraInfo on dedicated topics."""
import argparse
from dataclasses import dataclass
import json
import math
import os
from pathlib import Path
import re
import sys

import numpy as np
from calibration_publishing import latest_calibration, spin_publisher


@dataclass(frozen=True)
class CameraCalibration:
    serial: str
    frame: str
    width: int
    height: int
    model: str
    k: tuple
    d: tuple
    p: tuple


def load_camera_info(settings, calibration, calibration_file='', prefix='camera_'):
    serials = settings.get('serial_numbers')
    if (not isinstance(serials, list) or not serials or
            any(not isinstance(sn, str) or not re.fullmatch(r'[A-Za-z0-9_]+', sn) for sn in serials) or
            len(set(serials)) != len(serials)):
        raise ValueError('Expected unique configured camera IDs')
    if not re.fullmatch(r'[A-Za-z][A-Za-z0-9_]*', prefix):
        raise ValueError('Camera frame prefix must start with a letter and contain only letters, digits or underscores')
    width, height = calibration.get('image_width'), calibration.get('image_height')
    if width is None and height is None:
        match = re.fullmatch(r'Calibration(\d+)x(\d+)\.json', Path(calibration_file).name)
        if match:
            width, height = map(int, match.groups())
    if any(type(value) is not int or not 0 < value <= 2 ** 32 - 1 for value in (width, height)):
        raise ValueError('Calibration must contain positive image_width/image_height or a Calibration<width>x<height>.json filename')
    cameras = {}
    for entry in calibration.get('CAMERAS', []):
        serial = entry['SerialNumber']
        if serial in cameras:
            raise ValueError('Duplicate camera in calibration: ' + serial)
        matrix = np.asarray(entry['Intrinsic'], dtype=float).reshape(3, 3)
        distortion = np.asarray(entry['Distortion'], dtype=float)
        if (not np.isfinite(matrix).all() or matrix[0, 0] <= 0 or matrix[1, 1] <= 0 or
                not np.allclose(matrix[2], [0, 0, 1], atol=1e-8) or abs(np.linalg.det(matrix)) < 1e-12):
            raise ValueError('Invalid camera intrinsics for ' + serial)
        if distortion.ndim != 1 or not np.isfinite(distortion).all():
            raise ValueError('Invalid distortion coefficients for ' + serial)
        model = entry.get('distortion_model', entry.get('DistortionModel', calibration.get('distortion_model')))
        if model is None:
            model = {5: 'plumb_bob', 8: 'rational_polynomial'}.get(len(distortion))
        if model not in {'plumb_bob', 'rational_polynomial', 'equidistant'} or len(distortion) != {
                'plumb_bob': 5, 'rational_polynomial': 8, 'equidistant': 4}.get(model):
            raise ValueError('Unsupported distortion model or coefficient count for ' + serial)
        projection = np.zeros((3, 4))
        projection[:, :3] = matrix
        cameras[serial] = CameraCalibration(serial, prefix + serial + '_optical_frame', width, height, model,
            tuple(float(value) for value in matrix.flat), tuple(float(value) for value in distortion),
            tuple(float(value) for value in projection.flat))
    if set(cameras) != set(serials):
        raise ValueError('Calibration must contain exactly the configured cameras')
    return [cameras[serial] for serial in serials]


def camera_info_topics(base, serials):
    base = base.rstrip('/')
    if not re.fullmatch(r'/[A-Za-z_][A-Za-z0-9_]*(?:/[A-Za-z_][A-Za-z0-9_]*)*', base):
        raise ValueError('CALIBRATION_CAMERA_INFO_TOPIC_BASE must be an absolute ROS topic path')
    # Numeric serials need a letter in their ROS topic token; use the same
    # camera_<serial> convention as image topics rather than bare numeric names.
    return [base + '/camera_' + serial for serial in serials]


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--settings-file', default=os.getenv('CAMERA_CALIBRATION_FILE',
                        '/home/docker/workspace/cfg/CameraCalibrationSettings.json'))
    parser.add_argument('--calibration-file', help='Defaults to CALIBRATION_DATA/calibration/latest.json')
    parser.add_argument('--topic-base', default=os.getenv('CALIBRATION_CAMERA_INFO_TOPIC_BASE', '/mccs/calibration/info'))
    parser.add_argument('--frame-prefix', default=os.getenv('CALIBRATION_TF_FRAME_PREFIX', 'camera_'))
    parser.add_argument('--rate', type=float, default=os.getenv('CALIBRATION_CAMERA_INFO_RATE_HZ', '10'))
    if '--help' in sys.argv[1:]:
        parser.parse_args()
    from rclpy.node import Node
    from rclpy.utilities import remove_ros_args
    from sensor_msgs.msg import CameraInfo

    args = parser.parse_args(remove_ros_args(sys.argv)[1:])
    if not math.isfinite(args.rate) or not .1 <= args.rate <= 100:
        raise ValueError('CALIBRATION_CAMERA_INFO_RATE_HZ must be between 0.1 and 100 Hz')
    path = Path(args.calibration_file) if args.calibration_file else latest_calibration(
        os.getenv('CALIBRATION_DATA', '/home/docker/workspace/data'))
    cameras = load_camera_info(json.loads(Path(args.settings_file).read_text()),
                               json.loads(path.read_text()), path, args.frame_prefix)
    topics = camera_info_topics(args.topic_base, [camera.serial for camera in cameras])

    class Publisher(Node):
        def __init__(self):
            super().__init__('mccs_calibration_camera_info')
            self.outputs = []
            for camera, topic in zip(cameras, topics):
                message = CameraInfo()
                message.header.frame_id = camera.frame
                message.width, message.height = camera.width, camera.height
                message.distortion_model = camera.model
                message.k, message.d, message.p = camera.k, camera.d, camera.p
                message.r = (1., 0., 0., 0., 1., 0., 0., 0., 1.)
                # Full resolution, no binning/ROI, and no stereo rectification.
                self.outputs.append((self.create_publisher(CameraInfo, topic, 1), message))
            self.timer = self.create_timer(1 / args.rate, self.publish)
            self.publish()

        def publish(self):
            stamp = self.get_clock().now().to_msg()
            for publisher, message in self.outputs:
                message.header.stamp = stamp
                publisher.publish(message)

    return spin_publisher(Publisher, {'calibration': str(path), 'cameras': len(cameras),
                                    'topics': topics, 'rate_hz': args.rate})


if __name__ == '__main__':
    try:
        sys.exit(main())
    except Exception as error:
        print(json.dumps({'event': 'error', 'error': str(error)}), flush=True)
        sys.exit(1)
