#!/usr/bin/env bash
set -eo pipefail
# These compatibility entry points use ROS image capture, never video extraction.
if [[ -f "/opt/ros/${ROS_DISTRO:-jazzy}/setup.bash" ]]; then
  source "/opt/ros/${ROS_DISTRO:-jazzy}/setup.bash"
fi
if [[ -f /opt/mccs/ros2/setup.bash ]]; then source /opt/mccs/ros2/setup.bash; fi
settings="${CAMERA_CALIBRATION_FILE:-/home/docker/workspace/cfg/CameraCalibrationSettings.json}"
storage="${CALIBRATION_DATA:-/home/docker/workspace/data}"

if (( $# > 1 )); then echo 'Usage: calibrate.sh [capture-directory-or-image-directory]' >&2; exit 2; fi
images="${1:-${CALIBRATION_OUTPUT_DIR:-$storage/calib_images}}"
if [[ -d "$images/images" ]]; then images="$images/images"; fi
if [[ ! -d "$images" ]]; then echo "Calibration PNG directory not found: $images" >&2; exit 1; fi
solver="${ROS_CALIBRATOR_EXECUTABLE:-/opt/mccs/calibration/bin/Multi_Camera_Calibration}"
# Every manual solve also gets its own timestamped output directory.
"${MCCS_PYTHON_EXECUTABLE:-/opt/mccs/python/bin/python3}" - "$settings" "$storage" "$images" "$solver" <<'PY'
from datetime import datetime
import json
import os
from pathlib import Path
import subprocess
import sys

settings = json.loads(Path(sys.argv[1]).read_text())
directory = Path(sys.argv[2]) / 'calibration' / datetime.now().astimezone().strftime('%Y-%m-%d-%H-%M-%S')
directory.mkdir(parents=True, exist_ok=False)
settings['savedir'] = str(directory)
snapshot = directory / 'settings.json'
snapshot.write_text(json.dumps(settings, indent=2) + '\n')
heatmaps = os.getenv('CALIBRATION_HEATMAP_SCRIPT', '/opt/mccs/ros2/lib/ros2_multicam_interface/calibration_heatmaps.py')
subprocess.run([sys.executable, heatmaps, str(directory), '--images', sys.argv[3]], check=True)
subprocess.run([sys.argv[4], sys.argv[3], str(snapshot)], check=True)
print('Calibration output:', directory, flush=True)
PY
