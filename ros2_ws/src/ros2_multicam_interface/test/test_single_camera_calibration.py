#!/usr/bin/env python3
"""Offline single-camera solver regression with projected points and real PNG detection."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / 'scripts'))
from single_camera_calibration import calibrate, solve_intrinsics
from calibration_heatmaps import generate
from charuco_detector import create_detector

SETTINGS = {'serial_numbers': ['101'], 'pattern_size_first': 11, 'pattern_size_second': 7,
            'charuco_params_dict': 0, 'charuco_params_square_size': 80,
            'charuco_params_marker_to_square_ratio': 0.75, 'charuco_params_marker_border_pixel': 1,
            'calibration_capture_frames': 18}


class SingleCalibrationTests(unittest.TestCase):
    def test_recovers_intrinsics_and_five_distortion_coefficients(self):
        board = create_detector(SETTINGS).getBoard()
        objects = board.getChessboardCorners()
        intrinsic = np.array([[700, 0, 320], [0, 705, 240], [0, 0, 1]], dtype=float)
        distortion = np.array([-0.10, 0.03, 0.001, -0.002, 0.005])
        generator = np.random.default_rng(2026)
        observed = []
        for _ in range(24):
            rotation = generator.uniform([-0.4, -0.4, -0.2], [0.4, 0.4, 0.2])
            translation = np.array([-440, -280, 1600]) + generator.uniform([-150, -100, -250], [150, 100, 250])
            points, _ = cv2.projectPoints(objects, rotation, translation, intrinsic, distortion)
            observed.append(points.astype(np.float32))
        recovered, coefficients, report = solve_intrinsics([objects] * len(observed), observed, (640, 480))
        np.testing.assert_allclose(recovered, intrinsic, atol=0.01)
        np.testing.assert_allclose(coefficients.flatten(), distortion, atol=0.001)
        self.assertLess(report['mean_reprojection_error_px'], 0.001)
        self.assertEqual(report['points'], 24 * len(objects))
        with self.assertRaisesRegex(ValueError, 'At least three'):
            solve_intrinsics([objects] * 2, observed[:2], (640, 480))

    def test_model_specific_projection_and_aggregate_errors(self):
        board = create_detector(SETTINGS).getBoard()
        intrinsic = np.array([[430, 0, 320], [0, 435, 240], [0, 0, 1]], dtype=float)
        models = {'plumb_bob': [-0.1, 0.03, 0.001, -0.002, 0.005],
                  'rational_polynomial': [-0.2, 0.03, 0.001, -0.002, 0.01, 0.1, -0.02, 0.005],
                  'equidistant': [-0.1, 0.02, -0.002, 0.0003]}
        for model, values in models.items():
            with self.subTest(model=model):
                generator = np.random.default_rng(2026)
                objects, observed = [], []
                for index in range(30):
                    points = board.getChessboardCorners()[:20 + index % 40].reshape(-1, 1, 3).astype(float)
                    rotation = generator.uniform([-0.5, -0.5, -0.2], [0.5, 0.5, 0.2])
                    translation = np.array([-440, -280, 1000]) + generator.uniform([-150, -100, -200], [150, 100, 200])
                    project = cv2.fisheye.projectPoints if model == 'equidistant' else cv2.projectPoints
                    pixels, _ = project(points, rotation, translation, intrinsic, np.array(values))
                    objects.append(points.astype(np.float32))
                    observed.append(pixels.astype(np.float32))
                recovered, distortion, report = solve_intrinsics(objects, observed, (640, 480), model)
                self.assertEqual(distortion.size, len(values))
                self.assertEqual(report['distortion_model'], model)
                np.testing.assert_allclose(recovered, intrinsic, atol=0.1)
                self.assertLess(report['rms_reprojection_error_px'], 0.001)
                self.assertEqual(len(report['image_errors']), 30)
                self.assertEqual(report['points'], sum(len(points) for points in objects))
                weighted = sum(row['rms_reprojection_error_px'] ** 2 * row['points'] for row in report['image_errors'])
                self.assertAlmostEqual(report['rms_reprojection_error_px'], np.sqrt(weighted / report['points']))
                self.assertAlmostEqual(report['mean_reprojection_error_px'], sum(row['mean_reprojection_error_px'] * row['points'] for row in report['image_errors']) / report['points'])
                self.assertEqual(report['max_reprojection_error_px'], max(row['max_reprojection_error_px'] for row in report['image_errors']))
        with self.assertRaisesRegex(ValueError, 'Unsupported distortion model'):
            solve_intrinsics(objects, observed, (640, 480), 'unknown')

    def test_png_capture_solves_intrinsics_and_generates_coverage(self):
        settings = dict(SETTINGS)
        board = create_detector(settings).getBoard()
        pattern = board.generateImage((880, 560), marginSize=0, borderBits=1)
        texture = np.array([[0, 0], [879, 0], [879, 559], [0, 559]], np.float32)
        board_corners = np.array([[0, 0, 0], [880, 0, 0], [880, 560, 0], [0, 560, 0]], dtype=float)
        intrinsic = np.array([[700, 0, 320], [0, 705, 240], [0, 0, 1]], dtype=float)
        generator = np.random.default_rng(2026)
        with tempfile.TemporaryDirectory() as temporary:
            session = Path(temporary)
            images = session / 'capture' / 'images'
            images.mkdir(parents=True)
            (session / 'settings.json').write_text(json.dumps(settings))
            manifest = {'status': 'complete', 'capture_format': 'png', 'calibration_capture': True,
                        'frames': settings['calibration_capture_frames'], 'width': 640, 'height': 480}
            (session / 'capture' / 'session.json').write_text(json.dumps(manifest))
            for index in range(manifest['frames']):
                rotation, _ = cv2.Rodrigues(generator.uniform([-0.4, -0.4, -0.15], [0.4, 0.4, 0.15]))
                translation = np.array([-440, -280, 1500]) + generator.uniform([-80, -60, -150], [80, 60, 150])
                camera_points = board_corners @ rotation.T + translation
                pixels = camera_points @ intrinsic.T
                pixels = (pixels[:, :2] / pixels[:, 2:]).astype(np.float32)
                transform = cv2.getPerspectiveTransform(texture, pixels)
                image = cv2.warpPerspective(pattern, transform, (640, 480), borderValue=255)
                cv2.imwrite(str(images / f'cam101-{index + 1:04d}.png'), image)
            result, report = calibrate(session)
            camera = result['CAMERAS'][0]
            self.assertEqual(camera['SerialNumber'], '101')
            self.assertEqual(camera['ID'], 0)
            self.assertNotIn('Extrinsic', camera)
            self.assertEqual(len(camera['Intrinsic']), 9)
            self.assertEqual(len(camera['Distortion']), 5)
            self.assertEqual(camera['distortion_model'], 'plumb_bob')
            self.assertEqual(result['reprojection_error'], report)
            self.assertEqual(report['total_frames'], 18)
            self.assertEqual(report['used_frames'], 18)
            self.assertEqual(report['skipped_frames'], 0)
            self.assertEqual([row['frame'] for row in report['image_errors']], list(range(1, 19)))
            self.assertTrue(all(row['status'] == 'evaluated' for row in report['image_errors']))
            self.assertEqual((result['image_width'], result['image_height']), (640, 480))
            recovered = np.array(camera['Intrinsic']).reshape(3, 3)
            np.testing.assert_allclose(recovered[[0, 1], [0, 1]], [700, 705], rtol=0.04)
            self.assertLess(report['mean_reprojection_error_px'], 0.5)
            self.assertEqual(json.loads((session / 'Calibration640x480.json').read_text()), result)
            heatmaps = generate(session)
            self.assertEqual(len(heatmaps['cameras']), 1)
            self.assertEqual(heatmaps['cameras'][0]['total_frames'], 18)
            self.assertGreater(heatmaps['cameras'][0]['grid_coverage_pct'], 0)
            for model, count in [('rational_polynomial', 8), ('equidistant', 4)]:
                settings['distortion_model'] = model
                (session / 'settings.json').write_text(json.dumps(settings))
                alternative, alternative_report = calibrate(session)
                self.assertEqual(alternative['CAMERAS'][0]['distortion_model'], model)
                self.assertEqual(len(alternative['CAMERAS'][0]['Distortion']), count)
                self.assertEqual(alternative_report['used_frames'], 18)
                self.assertLess(alternative_report['mean_reprojection_error_px'], 0.5)
            settings['distortion_model'] = 'plumb_bob'
            (session / 'settings.json').write_text(json.dumps(settings))
            cv2.imwrite(str(images / 'cam101-0001.png'), np.full((480, 640), 255, np.uint8))
            partial, partial_report = calibrate(session)
            self.assertEqual(partial_report['used_frames'], 17)
            self.assertEqual(partial_report['skipped_frames'], 1)
            self.assertEqual(len(partial_report['image_errors']), 18)
            skipped = partial_report['image_errors'][0]
            self.assertEqual(skipped['file'], 'cam101-0001.png')
            self.assertEqual(skipped['status'], 'skipped')
            self.assertNotIn('rms_reprojection_error_px', skipped)
            self.assertEqual(partial['reprojection_error'], partial_report)
            cv2.imwrite(str(images / 'cam101-0001.png'), np.zeros((482, 640), np.uint8))
            with self.assertRaisesRegex(ValueError, 'Mixed calibration image resolutions'):
                calibrate(session)
            for path in images.glob('*.png'):
                cv2.imwrite(str(path), np.full((480, 640), 255, np.uint8))
            with self.assertRaisesRegex(ValueError, 'At least three'):
                calibrate(session)
            (images / 'cam101-0001.png').unlink()
            with self.assertRaisesRegex(ValueError, 'Cannot read calibration PNG'):
                calibrate(session)
            manifest['status'] = 'failed'
            (session / 'capture' / 'session.json').write_text(json.dumps(manifest))
            with self.assertRaisesRegex(ValueError, 'complete PNG capture'):
                calibrate(session)


if __name__ == '__main__':
    unittest.main()
