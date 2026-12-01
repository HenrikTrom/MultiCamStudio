#!/usr/bin/env python3
"""Plot recorded ChArUco corner coverage for each camera, without ROS or a GPU.

Usage: python3 calibration_heatmaps.py data/calibration/<timestamp>
Reads settings.json and capture/images/cam<SERIAL>-<FRAME>.png in that session.
Writes heatmaps/cam<SERIAL>.svg and heatmaps/summary.json. Each grid cell counts
frames containing at least one detected corner, rather than filling the board's
bounding box or counting the same cell multiple times in one frame.
"""
import argparse
import json
from pathlib import Path
import re
import sys
from xml.etree import ElementTree as ET
import cv2
import numpy as np
from charuco_detector import create_detector

SVG_NS = "http://www.w3.org/2000/svg"
ET.register_namespace("", SVG_NS)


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
    # Use a UI-sized viewBox while keeping the camera's aspect ratio. Vector
    # cells and text remain sharp at any zoom, including high-resolution views.
    plot_width = min(1024, max(width, 640))
    height = round(height * plot_width / width)
    width = plot_width
    # Keep cells, labels, and legend as vectors. The font stack matches the UI;
    # SVG text remains selectable and sharp when the preview is enlarged.
    svg = ET.Element(f"{{{SVG_NS}}}svg", {"width": str(width), "height": str(height + 160),
        "viewBox": f"0 0 {width} {height + 160}", "font-family": "Inter, system-ui, sans-serif",
        "fill": "#e1e8e4", "role": "img", "aria-labelledby": "title description"})

    def add(parent, tag, **attributes):
        return ET.SubElement(parent, f"{{{SVG_NS}}}{tag}",
                             {key.replace('_', '-'): str(value) for key, value in attributes.items()})

    def text(label, x, y, size=15, **attributes):
        add(svg, "text", x=x, y=y, font_size=size, **attributes).text = label

    def color(pixel):
        return f"#{int(pixel[2]):02x}{int(pixel[1]):02x}{int(pixel[0]):02x}"

    add(svg, "title", id="title").text = f"Camera {camera['serial']} corner coverage"
    add(svg, "desc", id="description").text = (
        "Frames with detected ChArUco corners per grid cell. Inner is the central image area; "
        "Outer is the 10% border band. Brighter cells have observations in more recorded frames.")
    add(svg, "rect", width=width, height=height + 160, fill="#181d1b")
    rows, columns = counts.shape
    intensity = np.round(counts * (255 / camera["total_frames"])).astype(np.uint8)
    colors = cv2.applyColorMap(intensity, cv2.COLORMAP_INFERNO)
    field = add(svg, "g", id="heatmap-grid", transform="translate(0 75)", shape_rendering="crispEdges")
    for row in range(rows):
        for column in range(columns):
            add(field, "rect", x=f"{column * width / columns:.3f}", y=f"{row * height / rows:.3f}",
                width=f"{width / columns:.3f}", height=f"{height / rows:.3f}", fill=color(colors[row, column]))
    add(svg, "rect", x=width * 0.1, y=75 + height * 0.1, width=width * 0.8,
        height=height * 0.8, fill="none", stroke="#a0a0a0", stroke_width=1)
    for label, x, y in [("Outer", 12, 75 + max(22, round(height * 0.06))),
                        ("Inner", round(width * 0.1) + 10, 100 + round(height * 0.1))]:
        add(svg, "rect", x=x - 5, y=y - 20, width=65, height=28, rx=4, fill="#181d1b")
        text(label, x, y, 17, font_weight=600)
    text(f"Camera {camera['serial']} | Recorded corner coverage", 16, 29, 22, font_weight=600)
    text(f"Board detected in {camera['detected_frames']}/{camera['total_frames']} frames | "
         f"{camera['corner_observations']} corner observations", 16, 54)
    if not camera["detected_frames"]:
        text("No ChArUco corners detected", width / 2, 75 + height / 2, 20, text_anchor="middle")
    text(f"Grid coverage {camera['grid_coverage_pct']:.1f}% | "
         f"Outer 10% coverage {camera['border_coverage_pct']:.1f}%", 16, height + 100, 16)
    gradient = add(add(svg, "defs"), "linearGradient", id="coverage-legend")
    palette = cv2.applyColorMap(np.arange(256, dtype=np.uint8)[None, :], cv2.COLORMAP_INFERNO)[0]
    for index in [*range(0, 256, 16), 255]:
        add(gradient, "stop", offset=f"{index / 255 * 100:.3f}%", stop_color=color(palette[index]))
    add(svg, "rect", x=16, y=height + 113, width=width - 32, height=12, fill="url(#coverage-legend)")
    text("0 frames", 16, height + 146, 13)
    text(f"{camera['total_frames']} frames", width - 16, height + 146, 13, text_anchor="end")
    text("Frames with detected corners per grid cell", width / 2, height + 146, 13, text_anchor="middle")
    return ET.tostring(svg, encoding="utf-8", xml_declaration=True).decode("utf-8") + "\n"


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
    summary = {"version": 2, "image_format": "svg", "session": session.name, "border_fraction": 0.1,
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
        camera = {"serial": serial, "file": f"cam{serial}.svg", "total_frames": len(files),
                  "detected_frames": detected_frames, "corner_observations": observations,
                  "width": width, "height": height, "grid_columns": columns, "grid_rows": rows,
                  "grid_counts": counts.tolist(), **coverage(counts)}
        temporary = output / f"cam{serial}.tmp.svg"
        temporary.write_text(render(counts, width, height, camera), encoding="utf-8")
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
