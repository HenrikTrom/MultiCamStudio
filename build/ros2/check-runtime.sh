#!/usr/bin/env bash
# Validate installed runtime artifacts. This does not acquire cameras or build code.
set -eo pipefail
source "/opt/ros/${ROS_DISTRO}/setup.bash"
source /opt/mccs/ros2/setup.bash

# ROS core includes CMake as a ROS dependency. Preserve that package, but keep
# native compilers and application build/dependency runners out of production.
for tool in gcc g++ c++ make colcon npm npx; do
  if command -v "$tool" >/dev/null 2>&1; then
    echo "Unexpected development tool in runtime: $tool" >&2
    exit 1
  fi
done
for program in camera_tab_ros2_web_streamer calibration_tab_ros2_image_recorder recording_tab_ros2_bag_recorder; do
  "/opt/mccs/ros2/lib/ros2_multicam_interface/$program" --help >/dev/null
done
python3 /opt/mccs/ros2/lib/ros2_multicam_interface/record_rosbag.py --help >/dev/null
python3 /opt/mccs/ros2/lib/ros2_multicam_interface/camera_control.py --help >/dev/null
python3 /opt/mccs/ros2/lib/ros2_multicam_interface/publish_calibration_tf.py --help >/dev/null
python3 /opt/mccs/ros2/lib/ros2_multicam_interface/publish_calibration_camera_info.py --help >/dev/null
/opt/mccs/python/bin/python3 /opt/mccs/ros2/lib/ros2_multicam_interface/calibration_heatmaps.py --help >/dev/null
/opt/mccs/python/bin/python3 /opt/mccs/ros2/lib/ros2_multicam_interface/single_camera_calibration.py --help >/dev/null
/opt/mccs/python/bin/python3 /opt/mccs/ros2/lib/ros2_multicam_interface/calibration_live.py --help >/dev/null
node --check /opt/mccs/web/server/calibration-live.mjs
ros2 bag record --help >/dev/null
test ! -e /opt/mccs/ros2/lib/ros2_multicam_interface/recording_tab_ros2_image_recorder
for program in /opt/mccs/ros2/lib/ros2_multicam_interface/*recorder /opt/mccs/calibration/bin/Multi_Camera_Calibration; do
  if ldd "$program" | grep -q 'not found'; then
    echo "Missing shared library for $program" >&2
    exit 1
  fi
done
if ldd /opt/mccs/ros2/lib/ros2_multicam_interface/calibration_tab_ros2_image_recorder | grep -Eq 'libav(codec|format|util)|libswscale'; then
  echo 'PNG calibration capture must not depend on FFmpeg/video encoding libraries' >&2
  exit 1
fi
node --check /opt/mccs/web/server/server.mjs
node --check /opt/mccs/web/server/system-status.mjs
node --check /opt/mccs/web/server/network.mjs
node --check /opt/mccs/web/server/camera-control.mjs
node --check /opt/mccs/web/server/workflows.mjs
node --check /opt/mccs/web/server/calibration-tf.mjs
node --check /opt/mccs/web/server/calibration-camera-info.mjs
node --check /opt/mccs/web/server/calibration-publisher.mjs
test -s /opt/mccs/web/dist/index.html
test -s /opt/mccs/web/dist/docs/index.html
test -s /opt/mccs/web/dist/docs/searchindex.js
test -s /opt/mccs/calibration/source/cfg/CameraCalibrationSettings.schema.json
/opt/mccs/python/bin/python3 - <<'PY'
import cv2
import numpy
import rclpy
import rosbag2_py
from sensor_msgs.msg import Image, CameraInfo
from std_srvs.srv import SetBool
from tf2_ros import TransformBroadcaster
from geometry_msgs.msg import TransformStamped
assert hasattr(cv2.aruco, 'CharucoDetector')
assert 'mcap' in rosbag2_py.get_registered_writers()
print('Runtime ready: prebuilt GUI, ROS streamer/recorders, calibration solver and Python validation')
PY
