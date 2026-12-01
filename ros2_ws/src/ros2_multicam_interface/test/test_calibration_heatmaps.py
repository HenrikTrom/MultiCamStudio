#!/usr/bin/env python3
"""Offline regression: real ChArUco detection, spatial coverage, empty views."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
from xml.etree import ElementTree as ET
import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from calibration_heatmaps import corner_cells, coverage, generate


class HeatmapTests(unittest.TestCase):
    def test_cells_reject_invalid_coordinates_and_count_each_cell_once(self):
        cells = corner_cells([[1, 1], [2, 2], [639.9, 479.9], [-1, 2],
                              [640, 0], [0, 480], [float('nan'), 0]], 640, 480, 32, 24)
        np.testing.assert_array_equal(cells, [0, 767])
        self.assertEqual(coverage(np.zeros((24, 32), int)),
                         {'grid_coverage_pct': 0.0, 'border_coverage_pct': 0.0})
        self.assertEqual(coverage(np.ones((24, 32), int)),
                         {'grid_coverage_pct': 100.0, 'border_coverage_pct': 100.0})

    def test_recordings_produce_independent_maps_and_preserve_empty_views(self):
        settings = {'serial_numbers': ['101', '202', '303'], 'pattern_size_first': 5,
                    'pattern_size_second': 4, 'charuco_params_dict': 0,
                    'charuco_params_square_size': 40, 'charuco_params_marker_to_square_ratio': 0.75,
                    'charuco_params_marker_border_pixel': 1}
        board = cv2.aruco.CharucoBoard((5, 4), 40, 30, cv2.aruco.getPredefinedDictionary(0))
        board.setLegacyPattern(True)
        pattern = board.generateImage((200, 160))
        with tempfile.TemporaryDirectory() as temporary:
            session = Path(temporary)
            images = session / 'capture' / 'images'
            images.mkdir(parents=True)
            (session / 'settings.json').write_text(json.dumps(settings))
            for serial in settings['serial_numbers']:
                for frame in range(1, 5):
                    image = np.full((480, 640), 255, np.uint8)
                    if serial != '303':
                        x, y = (10, 10) if serial == '101' and frame > 2 else (220, 160)
                        image[y:y + 160, x:x + 200] = pattern
                    cv2.imwrite(str(images / f'cam{serial}-{frame:04}.png'), image)
            report = generate(session)
            first, second, empty = report['cameras']
            self.assertEqual(first['detected_frames'], 4)
            self.assertEqual(second['detected_frames'], 4)
            self.assertGreater(first['grid_coverage_pct'], second['grid_coverage_pct'])
            self.assertGreater(first['border_coverage_pct'], 0)
            self.assertEqual(second['border_coverage_pct'], 0)
            self.assertEqual(empty['detected_frames'], 0)
            self.assertEqual(empty['corner_observations'], 0)
            self.assertEqual(empty['grid_coverage_pct'], 0)
            for camera in report['cameras']:
                counts = np.array(camera['grid_counts'])
                self.assertLessEqual(int(counts.max()), camera['total_frames'])
                self.assertTrue(camera['file'].endswith('.svg'))
                plot = ET.parse(session / 'heatmaps' / camera['file']).getroot()
                ns = {'svg': 'http://www.w3.org/2000/svg'}
                self.assertEqual(plot.tag, '{http://www.w3.org/2000/svg}svg')
                self.assertEqual(plot.attrib['viewBox'], '0 0 640 640')  # image + labels
                self.assertEqual(plot.attrib['font-family'], 'Inter, system-ui, sans-serif')
                self.assertEqual(len(plot.findall('.//svg:image', ns)), 0, 'Heatmaps must contain vector artwork')
                self.assertEqual(len(plot.findall(".//svg:g[@id='heatmap-grid']/svg:rect", ns)), counts.size)
                labels = {element.text for element in plot.findall('.//svg:text', ns)}
                self.assertTrue({'Inner', 'Outer'}.issubset(labels))
            self.assertEqual(json.loads((session / 'heatmaps' / 'summary.json').read_text()), report)
            cv2.imwrite(str(images / 'cam101-0001.png'), np.zeros((482, 640), np.uint8))
            with self.assertRaisesRegex(ValueError, 'Mixed calibration image resolutions'):
                generate(session)
            (images / 'cam101-0001.png').unlink()
            settings['serial_numbers'] = ['404']
            (session / 'settings.json').write_text(json.dumps(settings))
            with self.assertRaisesRegex(ValueError, 'No recorded PNG images'):
                generate(session)


if __name__ == '__main__':
    unittest.main()
