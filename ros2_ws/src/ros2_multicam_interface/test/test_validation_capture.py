#!/usr/bin/env python3
"""Validation capture cancellation must also stop its native recorder child."""
import os
from pathlib import Path
import signal
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from ros_images import capture_synchronized


class ValidationCaptureTests(unittest.TestCase):
    def test_bad_arguments_are_rejected_before_launch(self):
        for timeout, tolerance in [(0, 5), (121, 5), (15, -1), (15, float('nan'))]:
            with self.assertRaises(ValueError):
                capture_synchronized({'serial_numbers': ['101']}, timeout, tolerance)

    def test_recorder_errors_are_preserved(self):
        with tempfile.TemporaryDirectory() as temporary:
            script = Path(temporary) / 'recorder'
            script.write_text(f'#!{sys.executable}\nimport json\nprint(json.dumps({{"event":"error","error":"Camera 101: expected complete rgb8 images"}}))\nraise SystemExit(1)\n')
            script.chmod(0o755)
            with patch.dict(os.environ, {'ROS_CALIBRATION_RECORDER_EXECUTABLE': str(script)}):
                with self.assertRaisesRegex(RuntimeError, 'Camera 101: expected complete rgb8'):
                    capture_synchronized({'serial_numbers': ['101']})

    def test_termination_reaps_native_child(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            pidfile = root / 'pid'
            script = root / 'recorder'
            script.write_text(f'#!{sys.executable}\nimport os,time\nfrom pathlib import Path\nPath({str(pidfile)!r}).write_text(str(os.getpid()))\ntime.sleep(100)\n')
            script.chmod(0o755)
            code = f"import sys;sys.path.insert(0,{str(Path(__file__).resolve().parents[1] / 'scripts')!r});from ros_images import capture_synchronized;capture_synchronized({{'serial_numbers':['101']}})"
            process = subprocess.Popen([sys.executable, '-c', code], env={**os.environ, 'ROS_CALIBRATION_RECORDER_EXECUTABLE': str(script)})
            child_pid = None
            try:
                deadline = time.monotonic() + 5
                while not pidfile.exists():
                    self.assertIsNone(process.poll())
                    self.assertLess(time.monotonic(), deadline)
                    time.sleep(0.02)
                child_pid = int(pidfile.read_text())
                process.send_signal(signal.SIGTERM)
                self.assertEqual(process.wait(timeout=5), 128 + signal.SIGTERM)
                with self.assertRaises(ProcessLookupError):
                    os.kill(child_pid, 0)
            finally:
                if process.poll() is None:
                    process.kill(); process.wait()
                if child_pid:
                    try:
                        os.kill(child_pid, signal.SIGKILL)
                    except ProcessLookupError:
                        pass


if __name__ == '__main__':
    unittest.main()
