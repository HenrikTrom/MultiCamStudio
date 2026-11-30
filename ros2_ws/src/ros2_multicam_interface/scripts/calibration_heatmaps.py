#!/usr/bin/env python3
"""Plot recorded ChArUco corner coverage for each camera, without ROS or a GPU.

Usage: python3 calibration_heatmaps.py data/calibration/<timestamp>
Reads settings.json and capture/images/cam<SERIAL>-<FRAME>.png in that session.
Writes heatmaps/cam<SERIAL>.png and heatmaps/summary.json. Each grid cell counts
frames containing at least one detected corner, rather than filling the board's
bounding box or counting the same cell multiple times in one frame.
"""
import argparse
import json
from pathlib import Path
import re
import sys
import cv2
import numpy as np
from charuco_detector import create_detector


def corner_cells(points, width, height, columns, rows):
    points = np.asarray(points, dtype=float).reshape(-1, 2)
    points = points[np.isfinite(points).all(axis=1)]
    points = points[(points[:, 0] >= 0) & (points[:, 0] < width) &
                    (points[:, 1] >= 0) & (points[:, 1] < height)]
    cells = np.floor(points * [columns / width, rows / height]).astype(int)
    return np.unique(cells[:, 1] * columns + cells[:, 0])


def coverage(counts):
    rows, columns = counts.shape
    x = (np.arange(columns) + 0.5) / columns
    y = (np.arange(rows) + 0.5) / rows
    border = (x[None, :] < 0.1) | (x[None, :] > 0.9) | (y[:, None] < 0.1) | (y[:, None] > 0.9)
    occupied = counts > 0
    return {"grid_coverage_pct": round(float(occupied.mean() * 100), 2),
            "border_coverage_pct": round(float(occupied[border].mean() * 100), 2)}


def render(counts, width, height, camera):
    # Keep labels readable even for small recordings; coordinates still refer
    # to the original image and the plot keeps its aspect ratio.
    height = round(height * max(width, 640) / width)
    width = max(width, 640)
    # Use a common scale (0 .. all recorded frames) for all cameras in a run.
    intensity = np.round(counts * (255 / camera["total_frames"])).astype(np.uint8)
    field = cv2.resize(cv2.applyColorMap(intensity, cv2.COLORMAP_INFERNO),
                       (width, height), interpolation=cv2.INTER_NEAREST)
    # The inset outlines the outer 10% of the image; it is not a pass/fail limit.
    cv2.rectangle(field, (round(width * 0.1), round(height * 0.1)),
                  (round(width * 0.9), round(height * 0.9)), (160, 160, 160), 1)
    for label, x, y in [("Outer", 12, max(22, round(height * 0.06))),
                        ("Inner", round(width * 0.1) + 10, round(height * 0.1) + 25)]:
        (label_width, label_height), baseline = cv2.getTextSize(label, cv2.FONT_HERSHEY_SIMPLEX, 0.6, 1)
        cv2.rectangle(field, (x - 4, y - label_height - 4), (x + label_width + 4, y + baseline + 3), (24, 29, 27), -1)
        cv2.putText(field, label, (x, y), cv2.FONT_HERSHEY_SIMPLEX, 0.6, (235, 240, 238), 1, cv2.LINE_AA)
    page = np.full((height + 160, width, 3), (24, 29, 27), dtype=np.uint8)
    page[75:75 + height] = field
    text = lambda label, x, y, scale=0.5: cv2.putText(
        page, label, (x, y), cv2.FONT_HERSHEY_SIMPLEX, scale, (225, 232, 228), 1, cv2.LINE_AA)
    text(f"Camera {camera['serial']} | Recorded corner coverage", 16, 28, 0.65)
    text(f"Board detected in {camera['detected_frames']}/{camera['total_frames']} frames | "
         f"{camera['corner_observations']} corner observations", 16, 54)
    if not camera["detected_frames"]:
        text("No ChArUco corners detected", 16, 75 + height // 2, 0.7)
    text(f"Grid coverage {camera['grid_coverage_pct']:.1f}% | "
         f"Outer 10% coverage {camera['border_coverage_pct']:.1f}%", 16, height + 100)
    legend = cv2.applyColorMap(np.arange(256, dtype=np.uint8)[None, :], cv2.COLORMAP_INFERNO)
    page[height + 113:height + 125, 16:width - 16] = cv2.resize(legend, (width - 32, 12))
    text("0 frames", 16, height + 146, 0.42)
    label = f"{camera['total_frames']} frames"
    text(label, width - 100, height + 146, 0.42)
    text("Frames with detected corners per grid cell", max(115, width // 2 - 150), height + 146, 0.42)
    return page


def generate(session, settings_path=None, columns=32, images_path=None):
    session = Path(session)
    if not 10 <= columns <= 128:
        raise ValueError("Grid columns must be between 10 and 128")
    settings = json.loads(Path(settings_path or session / "settings.json").read_text())
    serials = settings["serial_numbers"]
    if not serials or len(set(serials)) != len(serials) or any(
            not isinstance(sn, str) or not re.fullmatch(r"[A-Za-z0-9_]+", sn) for sn in serials):
        raise ValueError("Settings require unique camera serial_numbers")
    detector = create_detector(settings)
    images = Path(images_path) if images_path else session / "capture" / "images"
    output = session / "heatmaps"
    output.mkdir(parents=True, exist_ok=True)
    summary = {"version": 1, "session": session.name, "border_fraction": 0.1,
               "metric": "frames_with_corners_per_cell", "cameras": []}
    dimensions = None
    for serial in serials:
        files = sorted(path for path in images.glob(f"cam{serial}-*.png")
                       if re.fullmatch(rf"cam{re.escape(serial)}-\d+\.png", path.name))
        if not files:
            raise ValueError(f"No recorded PNG images found for camera {serial}")
        counts = None
        detected_frames = observations = 0
        for path in files:
            image = cv2.imread(str(path), cv2.IMREAD_GRAYSCALE)
            if image is None:
                raise ValueError(f"Cannot read calibration image: {path}")
            height, width = image.shape
            if dimensions is None:
                dimensions = (width, height)
            if dimensions != (width, height):
                raise ValueError(f"Mixed calibration image resolutions: {path}")
            rows = max(10, round(columns * height / width))
            if counts is None:
                counts = np.zeros((rows, columns), dtype=np.int32)
            corners, ids, _, _ = detector.detectBoard(image)
            if corners is not None and ids is not None and len(ids):
                detected_frames += 1
                observations += len(ids)
                counts.flat[corner_cells(corners, width, height, columns, rows)] += 1
        camera = {"serial": serial, "file": f"cam{serial}.png", "total_frames": len(files),
                  "detected_frames": detected_frames, "corner_observations": observations,
                  "width": width, "height": height, "grid_columns": columns, "grid_rows": rows,
                  "grid_counts": counts.tolist(), **coverage(counts)}
        temporary = output / f"cam{serial}.tmp.png"
        if not cv2.imwrite(str(temporary), render(counts, width, height, camera)):
            raise OSError(f"Could not save heatmap for camera {serial}")
        temporary.replace(output / camera["file"])
        summary["cameras"].append(camera)
        print(f"Camera {serial}: {detected_frames}/{len(files)} frames with corners; "
              f"grid {camera['grid_coverage_pct']:.1f}%, border {camera['border_coverage_pct']:.1f}%", flush=True)
    temporary = output / "summary.tmp.json"
    temporary.write_text(json.dumps(summary, indent=2) + "\n")
    temporary.replace(output / "summary.json")
    return summary


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("session", type=Path, help="Calibration timestamp directory")
    parser.add_argument("--settings", type=Path, help="Override the session's settings.json")
    parser.add_argument("--grid-columns", type=int, default=32)
    parser.add_argument("--images", type=Path, help="Use an existing PNG directory for a manual calibration")
    args = parser.parse_args()
    generate(args.session, args.settings, args.grid_columns, args.images)


if __name__ == "__main__":
    try:
        main()
    except Exception as error:
        print(json.dumps({"event": "error", "error": f"Calibration heatmaps failed: {error}"}), flush=True)
        sys.exit(1)
