#!/usr/bin/env python3
"""Offline validation regression using real ChArUco images and marker conflicts."""
import json
from pathlib import Path
import sys
import tempfile
import unittest
import cv2
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
from charuco_detector import create_detector
from check_calibration import detect_patterns, save_reprojection_preview, validate


class ValidationDetectionTests(unittest.TestCase):
    settings = {"pattern_size_first": 11, "pattern_size_second": 7,
                "charuco_params_dict": 0, "charuco_params_square_size": 80,
                "charuco_params_marker_to_square_ratio": 0.75,
                "charuco_params_marker_border_pixel": 1}

    def test_independent_hd_views_include_every_source_and_bound_preview(self):
        images = {str(100 + index): np.zeros((1266, 1266, 3), np.uint8) for index in range(8)}
        observed = {sn: np.array([[200., 200.]]) for sn in images}
        predicted = {target: {source: np.array([[300. + index * 100, 600.]])
                             for index, source in enumerate(images)} for target in images}
        with tempfile.TemporaryDirectory() as temporary:
            legend = save_reprojection_preview(images, observed, predicted, Path(temporary))
            self.assertEqual([entry["serial"] for entry in legend], list(images))
            self.assertEqual(len({entry["color"] for entry in legend}), 8)
            preview = cv2.imread(str(Path(temporary) / "back_projeced3d.jpg"))
            self.assertLessEqual(preview.shape[1], 1920)
            self.assertLessEqual(preview.shape[0], 1080)
            for index, entry in enumerate(legend):
                hd = cv2.imread(str(Path(temporary) / f"view-{index}-hd.jpg"))
                thumbnail = cv2.imread(str(Path(temporary) / f"view-{index}-thumbnail.jpg"))
                self.assertEqual(hd.shape, (1080, 1080, 3))
                self.assertEqual(thumbnail.shape, (180, 180, 3))
                for source_index, source in enumerate(legend):
                    x, y = round((300 + source_index * 100) * 1080 / 1266), round(600 * 1080 / 1266)
                    expected = np.array([int(source["color"][offset:offset + 2], 16) for offset in (5, 3, 1)])
                    # Check the long, one-pixel cross arms as well as the center.
                    patch = hd[y - 1:y + 2, x + 8:x + 12].reshape(-1, 3).astype(float)
                    self.assertLess(np.min(np.linalg.norm(patch - expected, axis=1)), 110)
                self.assertFalse(np.any(images[entry["serial"]]), "Drawing must not change source images")

    def test_landscape_hd_view_preserves_aspect_ratio(self):
        images = {"101": np.full((2160, 3840, 3), 80, np.uint8)}
        observed = {"101": np.array([[200., 200.]])}
        predicted = {"101": {"101": np.array([[600., 600.]])}}
        with tempfile.TemporaryDirectory() as temporary:
            save_reprojection_preview(images, observed, predicted, Path(temporary))
            self.assertEqual(cv2.imread(str(Path(temporary) / "view-0-hd.jpg")).shape, (1080, 1920, 3))
            self.assertEqual(cv2.imread(str(Path(temporary) / "view-0-thumbnail.jpg")).shape, (180, 320, 3))

    def test_validation_generates_views_from_detected_board_ids(self):
        board = create_detector(self.settings).getBoard()
        pattern = board.generateImage((880, 560), marginSize=0)
        texture = np.array([[0, 0], [879, 0], [879, 559], [0, 559]], np.float32)
        corners = np.array([[0, 0, 0], [880, 0, 0], [880, 560, 0], [0, 560, 0]], dtype=float)
        rotation, _ = cv2.Rodrigues(np.array([0.1, -0.15, 0.03]))
        world = corners @ rotation.T + [-440, -280, 1800]
        intrinsic = np.array([[700, 0, 320], [0, 705, 240], [0, 0, 1]], dtype=float)
        images, entries = {}, []
        for index, serial in enumerate(["101", "202"]):
            vector = np.array([0., index * 0.03, 0.])
            translation = np.array([-index * 150., index * 5., 0.])
            pixels, _ = cv2.projectPoints(world, vector, translation, intrinsic, None)
            homography = cv2.getPerspectiveTransform(texture, pixels.reshape(-1, 2).astype(np.float32))
            images[serial] = cv2.cvtColor(cv2.warpPerspective(pattern, homography, (640, 480), borderValue=255), cv2.COLOR_GRAY2BGR)
            pose = np.eye(4)
            pose[:3, :3], _ = cv2.Rodrigues(vector)
            pose[:3, 3] = translation
            entries.append({"SerialNumber": serial, "Intrinsic": intrinsic.flatten().tolist(),
                            "Extrinsic": pose.flatten().tolist(), "Distortion": [0.] * 5})
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            calibration = output / "Calibration640x480.json"
            calibration.write_text(json.dumps({"CAMERAS": entries}))
            report = validate(images, {**self.settings, "main_cam_serial": "101"}, calibration, output)
            self.assertTrue(report["passed"])
            self.assertGreater(report["points"], 4)
            self.assertEqual([view["serial"] for view in report["preview_views"]], ["101", "202"])
            for view in report["preview_views"]:
                self.assertEqual(cv2.imread(str(output / view["file"])).shape, (480, 640, 3))
                self.assertEqual(cv2.imread(str(output / view["thumbnail_file"])).shape, (180, 240, 3))

    def image(self, extra_ids=()):
        board = create_detector(self.settings).getBoard()
        image = np.full((720, 1200), 255, np.uint8)
        image[80:640, 40:920] = board.generateImage((880, 560), marginSize=10)
        for index, marker_id in enumerate(extra_ids):
            y = 80 + index * 180
            image[y:y + 100, 1000:1100] = cv2.aruco.generateImageMarker(
                board.getDictionary(), marker_id, 100)
        return cv2.cvtColor(image, cv2.COLOR_GRAY2BGR)

    def test_unique_board_markers_pass_without_duplicate_preview(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            observations = detect_patterns({"101": self.image(), "202": self.image()}, self.settings, output)
            self.assertEqual({sn: points.shape for sn, points in observations.items()},
                             {"101": (60, 2), "202": (60, 2)})
            self.assertFalse((output / "duplicate_markers.jpg").exists())
            self.assertFalse((output / "duplicate_markers.json").exists())

    def test_duplicates_report_all_cameras_even_after_missing_board(self):
        images = {"missing": np.full((720, 1200, 3), 255, np.uint8),
                  "101": self.image([17, 22]), "202": self.image([17]), "303": self.image()}
        original = {sn: image.copy() for sn, image in images.items()}
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            with self.assertRaisesRegex(ValueError, r"Duplicate ArUco.*camera 101: IDs 17, 22.*camera 202: IDs 17"):
                detect_patterns(images, self.settings, output)
            report = json.loads((output / "duplicate_markers.json").read_text())
            self.assertEqual(report["cameras"], [{"serial": "101", "marker_ids": [17, 22]},
                                                   {"serial": "202", "marker_ids": [17]}])
            preview = cv2.imread(str(output / "duplicate_markers.jpg"))
            self.assertEqual(preview.shape, (720, 2 * 1200, 3),
                             "Only the two cameras with duplicate markers belong in the preview")
            # Both the board marker and its external duplicate must be highlighted.
            detector = create_detector(self.settings)
            _, _, markers, marker_ids = detector.detectBoard(images["101"])
            for points, marker_id in zip(markers, marker_ids.flatten()):
                if int(marker_id) != 17:
                    continue
                x, y = np.floor(points.reshape(-1, 2).min(axis=0)).astype(int) - 8
                pixel = preview[y, x].astype(int)  # Camera 101 is the first affected view.
                self.assertGreater(pixel[2], 150)
                self.assertGreater(pixel[2] - max(pixel[:2]), 80)
            for sn in images:
                self.assertTrue((output / f"{sn}_detected.png").is_file())
                np.testing.assert_array_equal(images[sn], original[sn])

    def test_single_affected_camera_preview_excludes_clean_cameras(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            with self.assertRaisesRegex(ValueError, "Duplicate ArUco"):
                detect_patterns({"101": self.image(), "202": self.image([17]), "303": self.image()},
                                self.settings, output)
            preview = cv2.imread(str(output / "duplicate_markers.jpg"))
            self.assertEqual(preview.shape, (720, 1200, 3))
            self.assertEqual(json.loads((output / "duplicate_markers.json").read_text())["cameras"],
                             [{"serial": "202", "marker_ids": [17]}])

    def test_missing_board_still_reports_visibility_error_without_duplicates(self):
        with tempfile.TemporaryDirectory() as temporary:
            output = Path(temporary)
            with self.assertRaisesRegex(ValueError, "Not enough ChArUco corners in camera 101"):
                detect_patterns({"101": np.zeros((720, 1200, 3), np.uint8), "202": self.image()},
                                self.settings, output)
            self.assertTrue((output / "202_detected.png").is_file())
            self.assertFalse((output / "duplicate_markers.jpg").exists())


if __name__ == "__main__":
    unittest.main()
