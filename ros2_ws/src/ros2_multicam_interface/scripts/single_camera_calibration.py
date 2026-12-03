#!/usr/bin/env python3
"""Solve ChArUco intrinsics from one session's original PNG images."""
import argparse
from datetime import datetime
import json
from pathlib import Path
import sys

import cv2
import numpy as np
from charuco_detector import create_detector


DISTORTION_MODELS = {'plumb_bob': 5, 'rational_polynomial': 8, 'equidistant': 4}


def solve_intrinsics(object_points, image_points, size, model='plumb_bob'):
    if model not in DISTORTION_MODELS:
        raise ValueError(f'Unsupported distortion model: {model}')
    if len(object_points) < 3 or len(object_points) != len(image_points):
        raise ValueError('At least three images with six ChArUco corners are required; move the board through different positions and angles')
    if model == 'equidistant':
        object_points = [np.asarray(points, np.float64).reshape(-1, 1, 3) for points in object_points]
        image_points = [np.asarray(points, np.float64).reshape(-1, 1, 2) for points in image_points]
        rms, intrinsic, distortion, rotations, translations = cv2.fisheye.calibrate(
            object_points, image_points, size, None, None,
            flags=cv2.fisheye.CALIB_RECOMPUTE_EXTRINSIC | cv2.fisheye.CALIB_FIX_SKEW,
            criteria=(cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 100, 1e-8))
        project = cv2.fisheye.projectPoints
    else:
        rms, intrinsic, distortion, rotations, translations = cv2.calibrateCamera(
            object_points, image_points, size, None, None,
            flags=cv2.CALIB_RATIONAL_MODEL if model == 'rational_polynomial' else 0)
        # OpenCV may return a 14-element vector with disabled terms set to zero.
        distortion = distortion.flatten()[:DISTORTION_MODELS[model]]
        project = cv2.projectPoints
    if not np.isfinite(rms) or not np.isfinite(intrinsic).all() or not np.isfinite(distortion).all() or \
            intrinsic[0, 0] <= 0 or intrinsic[1, 1] <= 0:
        raise ValueError('The intrinsic solver did not produce finite camera parameters')
    errors, image_errors = [], []
    for objects, observed, rotation, translation in zip(object_points, image_points, rotations, translations):
        projected, _ = project(objects, rotation, translation, intrinsic, distortion)
        residuals = np.linalg.norm(projected.reshape(-1, 2) - observed.reshape(-1, 2), axis=1)
        if not np.isfinite(residuals).all():
            raise ValueError('The selected distortion model produced non-finite reprojection errors')
        errors.extend(residuals.tolist())
        image_errors.append({'points': len(residuals), 'rms_reprojection_error_px': float(np.sqrt(np.mean(residuals ** 2))),
                             'mean_reprojection_error_px': float(np.mean(residuals)),
                             'max_reprojection_error_px': float(np.max(residuals))})
    report = {'distortion_model': model, 'rms_reprojection_error_px': float(np.sqrt(np.mean(np.square(errors)))),
              'mean_reprojection_error_px': float(np.mean(errors)),
              'max_reprojection_error_px': float(np.max(errors)), 'points': len(errors),
              'used_frames': len(object_points), 'image_errors': image_errors}
    return intrinsic, distortion, report


def atomic_json(path, value):
    temporary = path.with_suffix('.tmp.json')
    temporary.write_text(json.dumps(value, indent=2, allow_nan=False) + '\n')
    temporary.replace(path)


def calibrate(session):
    session = Path(session)
    settings = json.loads((session / 'settings.json').read_text())
    serials = settings['serial_numbers']
    if len(serials) != 1:
        raise ValueError('Single-camera calibration requires exactly one camera')
    serial = serials[0]
    model = settings.get('distortion_model', 'plumb_bob')
    if model not in DISTORTION_MODELS:
        raise ValueError(f'Unsupported distortion model: {model}')
    manifest = json.loads((session / 'capture' / 'session.json').read_text())
    expected = settings.get('calibration_capture_frames', 30)
    if manifest.get('status') != 'complete' or manifest.get('capture_format') != 'png' or \
            not manifest.get('calibration_capture') or manifest.get('frames') != expected:
        raise ValueError('Single-camera calibration requires a complete PNG capture')
    detector = create_detector(settings)
    board = detector.getBoard()
    board_points = board.getChessboardCorners()
    object_points, image_points = [], []
    size = None
    image_results, usable_frames = [], []
    for frame in range(1, expected + 1):
        path = session / 'capture' / 'images' / f'cam{serial}-{frame:04d}.png'
        image = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
        if image is None:
            raise ValueError(f'Cannot read calibration PNG: {path.name}')
        current_size = (image.shape[1], image.shape[0])
        if current_size != (manifest['width'], manifest['height']) or (size and size != current_size):
            raise ValueError(f'Mixed calibration image resolutions: {path.name}')
        size = current_size
        corners, ids, _, marker_ids = detector.detectBoard(image)
        if marker_ids is not None and len(np.unique(marker_ids)) != len(marker_ids):
            raise ValueError(f'Duplicate ArUco marker IDs in {path.name}; remove extra markers and capture again')
        image_result = {'frame': frame, 'file': path.name, 'points': 0 if ids is None else len(ids),
                        'status': 'skipped', 'reason': 'Insufficient non-collinear ChArUco corners'}
        image_results.append(image_result)
        if ids is None or len(ids) < 6 or board.checkCharucoCornersCollinear(ids):
            print(f'{path.name}: insufficient non-collinear ChArUco corners; skipping image', file=sys.stderr, flush=True)
            continue
        usable_frames.append(image_result)
        object_points.append(board_points[ids.flatten()].astype(np.float32))
        image_points.append(corners.astype(np.float32))
        print(f'{path.name}: detected {len(ids)} ChArUco corners', flush=True)
    intrinsic, distortion, report = solve_intrinsics(object_points, image_points, size, model)
    for image_result, metrics in zip(usable_frames, report['image_errors']):
        image_result.update(metrics, status='evaluated')
        image_result.pop('reason')
        print(f"{image_result['file']}: RMS {metrics['rms_reprojection_error_px']:.3f} px, "
              f"mean {metrics['mean_reprojection_error_px']:.3f} px, max {metrics['max_reprojection_error_px']:.3f} px", flush=True)
    report.update(total_frames=expected, skipped_frames=expected - len(usable_frames), image_errors=image_results)
    result = {'timestamp': datetime.now().astimezone().strftime('%Y-%m-%d_%H:%M:%S'),
              'main_cam_serial': serial, 'image_width': size[0], 'image_height': size[1],
              'CAMERAS': [{'SerialNumber': serial, 'ID': 0,
                           'distortion_model': model, 'Distortion': distortion.flatten().tolist(),
                           'Intrinsic': intrinsic.flatten().tolist()}], 'reprojection_error': report}
    atomic_json(session / 'intrinsic-report.json', report)
    output = session / f'Calibration{size[0]}x{size[1]}.json'
    atomic_json(output, result)
    print(f"Intrinsic calibration complete: {len(object_points)}/{expected} images, "
          f"model {model}, RMS {report['rms_reprojection_error_px']:.3f} px, mean reprojection error {report['mean_reprojection_error_px']:.3f} px", flush=True)
    print(f'Calibration output: {output}', flush=True)
    return result, report


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('session', type=Path, help='Single-camera session with settings.json and capture/images')
    args = parser.parse_args()
    calibrate(args.session)


if __name__ == '__main__':
    try:
        main()
    except Exception as error:
        print(json.dumps({'event': 'error', 'error': f'Single-camera calibration failed: {error}'}), flush=True)
        sys.exit(1)
