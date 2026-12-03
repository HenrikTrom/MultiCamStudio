#!/usr/bin/env python3
"""Validate calibration against a synchronized ROS RGB8 image set.

Adapted from multi-camera-calib/scripts/check_transform.py without camera SDKs.
Triangulation undistorts detections; reprojection uses each camera's full pose
and distortion, including when the reference camera pose is not identity.
"""
import argparse
from collections import Counter
import json
import math
import os
from pathlib import Path
import re
import sys
import cv2
import numpy as np
from ros_images import capture_synchronized
from charuco_detector import create_detector

REPROJECTION_COLORS = ("#ef767a", "#62b6ff", "#ffc857", "#ba9aff",
                       "#53d4c2", "#f397cb", "#b3cf62", "#f5a45d")


def save_reprojection_preview(images, observations, projected, output):
    """Save independent HD views and small tiles; math stays in source pixels.

    projected[target][source] contains the source camera's board pose projected
    into the target image. Keep the bounded mosaic for older API clients.
    """
    columns = min(3, math.ceil(math.sqrt(len(images))))
    rows = math.ceil(len(images) / columns)
    first = next(iter(images.values()))
    scale = min(1., (1920 // columns) / first.shape[1], (1080 // rows) / first.shape[0])
    width, height = max(1, round(first.shape[1] * scale)), max(1, round(first.shape[0] * scale))
    preview = np.zeros((height * rows, width * columns, 3), dtype=np.uint8)
    legend = [{"serial": serial, "color": REPROJECTION_COLORS[index % len(REPROJECTION_COLORS)]}
              for index, serial in enumerate(images)]
    for index, (serial, image) in enumerate(images.items()):
        hd_scale = min(1., 1920 / image.shape[1], 1080 / image.shape[0])
        hd_size = (max(1, round(image.shape[1] * hd_scale)), max(1, round(image.shape[0] * hd_scale)))
        hd = cv2.resize(image, hd_size, interpolation=cv2.INTER_AREA)
        for observed in observations[serial]:
            cv2.circle(hd, tuple(np.round(observed * hd_scale).astype(int)), 4, (235, 239, 237), 1)
        for source in legend:
            color = source["color"]
            bgr = tuple(int(color[offset:offset + 2], 16) for offset in (5, 3, 1))
            for predicted in projected[serial][source["serial"]]:
                pixel = predicted * hd_scale
                if np.isfinite(pixel).all() and -25 <= pixel[0] <= hd_size[0] + 25 and -25 <= pixel[1] <= hd_size[1] + 25:
                    cv2.drawMarker(hd, tuple(np.round(pixel).astype(int)),
                                   bgr, cv2.MARKER_CROSS, 25, 1)
        thumbnail_scale = min(1., 320 / hd_size[0], 180 / hd_size[1])
        thumbnail = cv2.resize(hd, (max(1, round(hd_size[0] * thumbnail_scale)),
                                   max(1, round(hd_size[1] * thumbnail_scale))), interpolation=cv2.INTER_AREA)
        for name, view in ((f"view-{index}-hd.jpg", hd), (f"view-{index}-thumbnail.jpg", thumbnail)):
            if not cv2.imwrite(str(output / name), view):
                raise OSError("Could not save validation camera view")
        tile = cv2.resize(hd, (width, height), interpolation=cv2.INTER_AREA)
        y, x = (index // columns) * height, (index % columns) * width
        preview[y:y + height, x:x + width] = tile
    if not cv2.imwrite(str(output / "back_projeced3d.jpg"), preview):
        raise OSError("Could not save validation preview")
    return legend


def load_calibration(path, serials):
    document = json.loads(Path(path).read_text())
    cameras = {}
    for entry in document["CAMERAS"]:
        sn = entry["SerialNumber"]
        if sn in cameras:
            raise ValueError("Duplicate camera in calibration: " + sn)
        matrix = np.asarray(entry["Intrinsic"], dtype=float).reshape(3, 3)
        pose = np.asarray(entry["Extrinsic"], dtype=float).reshape(4, 4)
        distortion = np.asarray(entry["Distortion"], dtype=float).reshape(-1)
        if not all(np.isfinite(value).all() for value in (matrix, pose, distortion)):
            raise ValueError("Calibration contains non-finite camera parameters")
        if matrix[0, 0] <= 0 or matrix[1, 1] <= 0 or abs(np.linalg.det(matrix)) < 1e-12:
            raise ValueError("Invalid camera intrinsics for " + sn)
        if not np.allclose(pose[3], [0, 0, 0, 1], atol=1e-5) or not np.allclose(
                pose[:3, :3] @ pose[:3, :3].T, np.eye(3), atol=1e-3):
            raise ValueError("Invalid camera pose for " + sn)
        cameras[sn] = {"K": matrix, "pose": pose, "distortion": distortion}
    if set(cameras) != set(serials) or len(serials) < 2:
        raise ValueError("Calibration must contain exactly the configured cameras (at least two)")
    return cameras, document


def save_duplicate_preview(views, duplicates, output):
    """Show affected cameras, with every occurrence of a repeated marker ID boxed."""
    tiles = []
    for sn, image, markers, marker_ids in views:
        repeated = duplicates.get(sn)
        if not repeated:
            continue
        annotated = image.copy()
        if marker_ids is not None:
            for points, marker_id in zip(markers, marker_ids.flatten()):
                if int(marker_id) not in repeated:
                    continue
                points = points.reshape(-1, 2)
                low = np.floor(points.min(axis=0)).astype(int) - 8
                high = np.ceil(points.max(axis=0)).astype(int) + 8
                cv2.rectangle(annotated, tuple(low), tuple(high), (0, 0, 255), 3)
        tiles.append(annotated)
    columns = min(3, math.ceil(math.sqrt(len(tiles))))
    tiles.extend([np.zeros_like(tiles[0]) for _ in range((-len(tiles)) % columns)])
    preview = np.vstack([np.hstack(tiles[index:index + columns]) for index in range(0, len(tiles), columns)])
    if not cv2.imwrite(str(output / "duplicate_markers.jpg"), preview):
        raise OSError("Could not save duplicate marker preview")
    (output / "duplicate_markers.json").write_text(json.dumps({"cameras": [
        {"serial": sn, "marker_ids": ids} for sn, ids in duplicates.items()
    ]}, indent=2) + "\n")


def detect_patterns(images, settings, output, return_ids=False):
    detector = create_detector(settings)
    detected = {}
    duplicates, views, missing = {}, [], []
    for sn, image in images.items():
        corners, ids, markers, marker_ids = detector.detectBoard(image)
        count = len(ids) if ids is not None and corners is not None else 0
        repeated = sorted(index for index, occurrences in Counter(
            marker_ids.flatten().tolist() if marker_ids is not None else []).items() if occurrences > 1)
        if repeated:
            duplicates[sn] = repeated
        views.append((sn, image, markers, marker_ids))
        if count < 4:
            missing.append(sn)
        else:
            detected[sn] = {int(index): point for index, point in zip(ids.flatten(), corners.reshape(-1, 2))}
        annotated = image.copy()
        if count:
            cv2.aruco.drawDetectedCornersCharuco(annotated, corners, ids)
        if marker_ids is not None:
            cv2.aruco.drawDetectedMarkers(annotated, markers, marker_ids)
        if not cv2.imwrite(str(output / f"{sn}_detected.png"), annotated):
            raise OSError("Could not write validation detection image")
        print(f"Camera {sn}: {count} ChArUco corners", flush=True)
    if duplicates:
        save_duplicate_preview(views, duplicates, output)
        details = "; ".join(f"camera {sn}: IDs {', '.join(map(str, ids))}" for sn, ids in duplicates.items())
        raise ValueError(f"Duplicate ArUco marker IDs detected ({details}). "
                         "Cover or move extra markers outside the calibration board; "
                         "see the red boxes in the validation preview.")
    if missing:
        raise ValueError(f"Not enough ChArUco corners in camera {', '.join(missing)}; make the calibration board visible")
    common = sorted(set.intersection(*(set(points) for points in detected.values())))
    if len(common) < 4:
        raise ValueError("At least four common ChArUco corners must be visible in all cameras")
    observations = {sn: np.array([detected[sn][index] for index in common], dtype=float) for sn in images}
    return (observations, common) if return_ids else observations


def reproject_all_views(observations, cameras, board_points):
    """Estimate the board in each source view, then project into every target.

    A pixel from one camera cannot be drawn directly onto another camera's
    image. Transform the independently estimated board poses through world
    coordinates, honoring both cameras' extrinsics and lens distortion.
    """
    projected = {serial: {} for serial in observations}
    board_points = np.asarray(board_points, dtype=float)
    for source, detected in observations.items():
        camera = cameras[source]
        ok, rotation, translation = cv2.solvePnP(board_points, detected, camera["K"], camera["distortion"])
        if not ok:
            raise ValueError("Could not estimate board pose in camera " + source)
        board_rotation, _ = cv2.Rodrigues(rotation)
        source_points = board_points @ board_rotation.T + translation.reshape(3)
        world_points = (source_points - camera["pose"][:3, 3]) @ camera["pose"][:3, :3]
        for target in observations:
            camera = cameras[target]
            target_points = world_points @ camera["pose"][:3, :3].T + camera["pose"][:3, 3]
            rotation, _ = cv2.Rodrigues(camera["pose"][:3, :3])
            coordinates, _ = cv2.projectPoints(world_points, rotation, camera["pose"][:3, 3],
                                               camera["K"], camera["distortion"])
            coordinates = coordinates.reshape(-1, 2)
            coordinates[target_points[:, 2] <= 0] = np.nan
            projected[target][source] = coordinates
    return projected


def triangulate_and_reproject(observations, cameras):
    serials = list(observations)
    count = len(observations[serials[0]])
    normalized = {sn: cv2.undistortPoints(points.reshape(-1, 1, 2), cameras[sn]["K"],
        cameras[sn]["distortion"]).reshape(-1, 2) for sn, points in observations.items()}
    points = []
    for index in range(count):
        rows = []
        for sn in serials:
            x, y = normalized[sn][index]
            projection = cameras[sn]["pose"][:3]
            rows.extend([x * projection[2] - projection[0], y * projection[2] - projection[1]])
        _, singular, vectors = np.linalg.svd(rows)
        homogeneous = vectors[-1]
        if singular[-2] < 1e-10 or abs(homogeneous[3]) < 1e-12:
            raise ValueError("Degenerate triangulation; check camera baselines and calibration")
        point = homogeneous[:3] / homogeneous[3]
        if not np.isfinite(point).all() or any((cameras[sn]["pose"] @ np.r_[point, 1])[2] <= 0 for sn in serials):
            raise ValueError("Triangulation put a board corner behind a camera")
        points.append(point)
    projected, errors = {}, {}
    for sn in serials:
        camera = cameras[sn]
        rotation, _ = cv2.Rodrigues(camera["pose"][:3, :3])
        coordinates, _ = cv2.projectPoints(np.asarray(points), rotation, camera["pose"][:3, 3],
            camera["K"], camera["distortion"])
        projected[sn] = coordinates.reshape(-1, 2)
        errors[sn] = np.linalg.norm(projected[sn] - observations[sn], axis=1)
    return projected, errors


def validate(images, settings, calibration_file, output, threshold=5.0):
    output = Path(output)
    output.mkdir(parents=True, exist_ok=True)
    dimensions = {image.shape[:2] for image in images.values()}
    if len(dimensions) != 1:
        raise ValueError("All camera images must have the same resolution")
    height, width = next(iter(dimensions))
    cameras, document = load_calibration(calibration_file, list(images))
    match = re.search(r"Calibration(\d+)x(\d+)\.json$", str(calibration_file))
    expected = (document.get("image_width"), document.get("image_height"))
    if all(expected):
        if expected != (width, height):
            raise ValueError("Calibration resolution does not match the ROS images")
    elif not match or tuple(map(int, match.groups())) != (width, height):
        raise ValueError("Cannot verify calibration resolution against the ROS images")
    observations, common = detect_patterns(images, settings, output, return_ids=True)
    _, errors = triangulate_and_reproject(observations, cameras)
    board_points = create_detector(settings).getBoard().getChessboardCorners()[common]
    projected = reproject_all_views(observations, cameras, board_points)
    serial = settings["main_cam_serial"]
    if serial not in images:
        raise ValueError("main_cam_serial must be a configured camera")
    legend = save_reprojection_preview(images, observations, projected, output)
    values = np.concatenate(list(errors.values()))
    mean = float(np.mean(values))
    report = {"passed": mean <= threshold, "mean_reprojection_error_px": mean,
        "max_reprojection_error_px": float(np.max(values)), "threshold_px": threshold,
        "points": len(observations[serial]), "width": width, "height": height,
        "camera_colors": legend,
        "preview_views": [{"serial": sn, "file": f"view-{index}-hd.jpg",
                           "thumbnail_file": f"view-{index}-thumbnail.jpg"}
                          for index, sn in enumerate(images)],
        "per_camera_mean_px": {sn: float(np.mean(error)) for sn, error in errors.items()},
        "calibration_file": str(calibration_file)}
    (output / "validation.json").write_text(json.dumps(report, indent=2) + "\n")
    print(json.dumps(report), flush=True)
    return report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("calib_settings_file")
    parser.add_argument("data_dir", help="New validation output directory")
    parser.add_argument("--calibration-file")
    parser.add_argument("--timeout", type=float, default=float(os.getenv("RECORD_START_TIMEOUT_SEC", 15)))
    parser.add_argument("--sync-tolerance-ms", type=float, default=float(os.getenv("RECORD_SYNC_TOLERANCE_MS", 5)))
    parser.add_argument("--max-error-px", type=float, default=float(os.getenv("CALIBRATION_MAX_REPROJECTION_ERROR_PX", 5)))
    args = parser.parse_args()
    if not all(math.isfinite(value) and value > 0 for value in (args.timeout, args.max_error_px)) or not 0 <= args.sync_tolerance_ms <= 100:
        raise ValueError("Invalid validation timeout, tolerance or error threshold")
    settings = json.loads(Path(args.calib_settings_file).read_text())
    images, stamps = capture_synchronized(settings, args.timeout, args.sync_tolerance_ms, Path(args.data_dir) / 'capture')
    height, width = next(iter(images.values())).shape[:2]
    calibration = args.calibration_file
    if not calibration:
        directory = Path(settings["savedir"])
        direct = directory / f"Calibration{width}x{height}.json"
        if direct.is_file():
            calibration = str(direct)
        else:
            index = json.loads((directory / "latest.json").read_text())
            calibration = index.get("calibration")
            if not calibration or not Path(calibration).is_file():
                raise ValueError("No published calibration is available; run calibration or pass --calibration-file")
    report = validate(images, settings, calibration, args.data_dir, args.max_error_px)
    report["source_timestamps_ns"] = stamps
    (Path(args.data_dir) / "validation.json").write_text(json.dumps(report, indent=2) + "\n")
    if not report["passed"]:
        print(json.dumps({"event": "error", "error": f"Mean reprojection error {report['mean_reprojection_error_px']:.2f} px exceeds the {args.max_error_px:g} px limit"}), flush=True)
    return 0 if report["passed"] else 1


if __name__ == "__main__":
    try:
        sys.exit(main())
    except Exception as error:
        print(json.dumps({"event": "error", "error": f"Calibration validation failed: {error}"}), flush=True)
        sys.exit(1)
