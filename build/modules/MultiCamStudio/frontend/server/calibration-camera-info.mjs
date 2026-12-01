import { createCalibrationPublisher } from './calibration-publisher.mjs';

export function createCalibrationCameraInfo(options, log) {
  return createCalibrationPublisher(options, log, {
    enabled: options.publishCalibrationCameraInfo ??
      (process.env.PUBLISH_CALIBRATION_CAMERA_INFO || 'false').trim().toLowerCase() === 'true',
    script: options.calibrationCameraInfoScript ?? process.env.ROS_CALIBRATION_CAMERA_INFO_SCRIPT ??
      '/opt/mccs/ros2/lib/ros2_multicam_interface/publish_calibration_camera_info.py',
    label: 'ROS camera-info publisher', tag: 'camera-info',
    readyMessage: (event, path) => `Publishing ROS camera info from ${path} (${event.cameras} cameras: ${(event.topics ?? []).join(', ')})`,
  });
}
