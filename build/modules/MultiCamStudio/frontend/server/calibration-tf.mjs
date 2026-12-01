import { createCalibrationPublisher } from './calibration-publisher.mjs';

export function createCalibrationTf(options, log) {
  return createCalibrationPublisher(options, log, {
    enabled: options.publishCalibrationTf ?? (process.env.PUBLISH_CALIBRATION_TF || 'false').trim().toLowerCase() === 'true',
    script: options.calibrationTfScript ?? process.env.ROS_CALIBRATION_TF_SCRIPT ??
      '/opt/mccs/ros2/lib/ros2_multicam_interface/publish_calibration_tf.py',
    label: 'ROS transform publisher', tag: 'tf',
    readyMessage: (event, path) => `Publishing ROS TF from ${path} (${event.transforms} transforms, parent ${event.parent})`,
  });
}
