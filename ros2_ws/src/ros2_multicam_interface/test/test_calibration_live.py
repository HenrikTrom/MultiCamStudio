#!/usr/bin/env python3
"""Incremental recorded coverage matches offline heatmaps and resets per session."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from calibration_live import RecordedCoverage
from calibration_heatmaps import generate
from charuco_detector import create_detector


class LiveCoverageTests(unittest.TestCase):
    def test_accumulation_missing_images_and_session_reset(self):
        settings = {'serial_numbers': ['101', '202'], 'pattern_size_first': 5, 'pattern_size_second': 4,
                    'charuco_params_dict': 0, 'charuco_params_square_size': 40,
                    'charuco_params_marker_to_square_ratio': 0.75, 'charuco_params_marker_border_pixel': 1}
        pattern = create_detector(settings).getBoard().generateImage((200, 160))
        tracker = RecordedCoverage(settings)
        with tempfile.TemporaryDirectory() as temporary:
            session = Path(temporary)
            images = session / 'capture' / 'images'
            images.mkdir(parents=True)
            (session / 'settings.json').write_text(json.dumps(settings))
            tracker.update(images)
            self.assertIsNone(tracker.summary('101'))
            for frame in range(1, 4):
                for serial in settings['serial_numbers']:
                    image = np.full((480, 640), 255, np.uint8)
                    if serial == '101':
                        x = 20 + frame * 90
                        image[80:240, x:x + 200] = pattern
                    cv2.imwrite(str(images / f'cam{serial}-{frame:04}.png'), image)
                    if serial == '101':
                        tracker.update(images)
                        self.assertEqual(tracker.summary('101')['frames'] if tracker.summary('101') else 0, frame - 1,
                                         'Wait for the complete synchronized image set')
                tracker.update(images)
                self.assertEqual(tracker.summary('101')['frames'], frame)
                self.assertEqual(tracker.summary('101')['detectedFrames'], frame)
                self.assertEqual(tracker.summary('202')['detectedFrames'], 0)
                self.assertGreater(tracker.summary('101')['grid_coverage_pct'], 0)
            summary = tracker.summary('101')
            for _ in range(3):
                tracker.update(images)
                self.assertEqual(tracker.summary('101'), summary, 'Never count an image twice')
            offline = generate(session)
            for camera in offline['cameras']:
                live = tracker.summary(camera['serial'])
                self.assertEqual(live['gridCounts'], camera['grid_counts'])
                self.assertEqual(live['grid_coverage_pct'], camera['grid_coverage_pct'])
                self.assertEqual(live['border_coverage_pct'], camera['border_coverage_pct'])
            tracker.update(session / 'another' / 'images')
            self.assertIsNone(tracker.summary('101'), 'A new recording starts empty')
            tracker.update(None)
            self.assertIsNone(tracker.summary('202'))


if __name__ == '__main__':
    unittest.main()
