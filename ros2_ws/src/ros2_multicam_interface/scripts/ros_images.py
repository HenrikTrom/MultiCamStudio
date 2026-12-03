"""One-shot validation acquisition using the same native matcher as PNG capture."""
import json
import math
import os
from pathlib import Path
import signal
import subprocess
import tempfile
import threading

import cv2


def capture_synchronized(settings, timeout=15.0, tolerance_ms=5.0, output=None):
    ids = settings['serial_numbers']
    if not ids or len(set(ids)) != len(ids):
        raise ValueError('Expected unique configured camera IDs')
    if not math.isfinite(timeout) or not 1 <= timeout <= 120 or \
            not math.isfinite(tolerance_ms) or not 0 <= tolerance_ms <= 100:
        raise ValueError('Invalid capture timeout (1–120 seconds) or synchronization tolerance (0–100 ms)')
    executable = os.environ.get('ROS_CALIBRATION_RECORDER_EXECUTABLE') or str(
        Path(__file__).resolve().with_name('calibration_tab_ros2_image_recorder'))
    with tempfile.TemporaryDirectory(prefix='mccs-validation-capture-') as temporary:
        temporary = Path(temporary)
        snapshot = temporary / 'settings.json'
        snapshot.write_text(json.dumps(settings))
        directory = Path(output).resolve() if output is not None else temporary / 'capture'
        environment = {**os.environ, 'RECORD_START_TIMEOUT_SEC': str(timeout),
                       'RECORD_SYNC_TOLERANCE_MS': str(tolerance_ms)}
        process = subprocess.Popen([executable, '--frame', str(snapshot), str(directory)],
                                   env=environment, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True)
        previous = None
        install_handler = threading.current_thread() is threading.main_thread()

        def cancelled(signum, _):
            raise SystemExit(128 + signum)

        if install_handler:
            previous = signal.signal(signal.SIGTERM, cancelled)
        try:
            try:
                log, _ = process.communicate(timeout=timeout + 30)
            except subprocess.TimeoutExpired as error:
                raise TimeoutError('Synchronized PNG capture did not finish within the capture and image-writing timeout') from error
        finally:
            if process.poll() is None:
                process.terminate()
                try:
                    process.wait(timeout=2)
                except subprocess.TimeoutExpired:
                    process.kill()
                    process.wait()
            if install_handler:
                signal.signal(signal.SIGTERM, previous)
        if process.returncode:
            detail = ''
            for line in log.splitlines():
                try:
                    event = json.loads(line)
                    if event.get('error'):
                        detail = event['error']
                except (ValueError, AttributeError):
                    pass
            raise RuntimeError(detail or f'Synchronized PNG capture failed (exit {process.returncode}): {log[-1500:]}')
        manifest = json.loads((directory / 'session.json').read_text())
        if manifest.get('status') != 'complete' or manifest.get('frames') != 1 or manifest.get('capture_format') != 'png' or \
                manifest.get('serial_numbers') != ids:
            raise ValueError('Native recorder did not save one complete synchronized PNG set')
        rows = [json.loads(line) for line in (directory / 'frame_timestamps.jsonl').read_text().splitlines()]
        if len(rows) != 1:
            raise ValueError('Expected timestamps for exactly one synchronized image set')
        stamps = rows[0]['source_timestamps_ns']
        if len(stamps) != len(ids) or any(not isinstance(stamp, int) or stamp <= 0 for stamp in stamps) or \
                max(stamps) - min(stamps) > tolerance_ms * 1_000_000:
            raise ValueError('Captured image timestamps exceed the synchronization tolerance')
        images = {}
        for serial in ids:
            image = cv2.imread(str(directory / f'cam{serial}.png'), cv2.IMREAD_COLOR)
            if image is None or image.shape[:2] != (manifest['height'], manifest['width']):
                raise ValueError(f'Cannot read original-resolution synchronized PNG for camera {serial}')
            images[serial] = image
        return images, stamps
