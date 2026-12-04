import { apiFetch } from "../api/runtime";
import { useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import { X } from "lucide-react";
import { latestCalibrationJsonUrl } from "../api/backend";
import { createView, orbitView, panView, pickOrbitCenter, projectPoint, toViewPoint, type Point3 } from "./orbit";

type CalibrationCamera = {
  SerialNumber: string;
  Intrinsic: number[];
  Extrinsic: number[];
};
type CalibrationData = {
  image_width?: number;
  image_height?: number;
  main_cam_serial?: string;
  CAMERAS: CalibrationCamera[];
};
type CameraGeometry = {
  serial: string;
  main: boolean;
  center: Point3;
  corners: Point3[];
  color: string;
};

const colors = ["#4fa574", "#5f8ed6", "#d28a4a", "#a56ccc", "#d45f65", "#56a5ad"];

function add(left: Point3, right: Point3): Point3 {
  return [left[0] + right[0], left[1] + right[1], left[2] + right[2]];
}

function toReference(point: Point3, matrix: number[]): Point3 {
  return [
    matrix[0] * point[0] + matrix[1] * point[1] + matrix[2] * point[2] + matrix[3],
    matrix[4] * point[0] + matrix[5] * point[1] + matrix[6] * point[2] + matrix[7],
    matrix[8] * point[0] + matrix[9] * point[1] + matrix[10] * point[2] + matrix[11],
  ];
}

function cameraGeometry(data: CalibrationData): CameraGeometry[] {
  const centers = data.CAMERAS.map((camera) => {
    const matrix = camera.Extrinsic;
    const translation: Point3 = [matrix[3], matrix[7], matrix[11]];
    const center: Point3 = [
      -(matrix[0] * translation[0] + matrix[4] * translation[1] + matrix[8] * translation[2]),
      -(matrix[1] * translation[0] + matrix[5] * translation[1] + matrix[9] * translation[2]),
      -(matrix[2] * translation[0] + matrix[6] * translation[1] + matrix[10] * translation[2]),
    ];
    return { camera, center };
  });
  const baseline = Math.max(500, ...centers.flatMap((left) => centers.map((right) =>
    Math.hypot(left.center[0] - right.center[0], left.center[1] - right.center[1], left.center[2] - right.center[2]),
  )));
  const depth = baseline * 0.28;

  return centers.map(({ camera, center }, index) => {
    const intrinsic = camera.Intrinsic;
    const matrix = camera.Extrinsic;
    const fx = intrinsic[0];
    const fy = intrinsic[4];
    const cx = intrinsic[2];
    const cy = intrinsic[5];
    const width = data.image_width ?? Math.max(1, Math.round(intrinsic[2] * 2));
    const height = data.image_height ?? Math.max(1, Math.round(intrinsic[5] * 2));
    const imageCorners: Array<[number, number]> = [[0, 0], [width, 0], [width, height], [0, height]];
    const corners = imageCorners.map(([u, v]): Point3 => {
      const local: Point3 = [(u - cx) / fx * depth, (v - cy) / fy * depth, depth];
      return add(center, [
        matrix[0] * local[0] + matrix[4] * local[1] + matrix[8] * local[2],
        matrix[1] * local[0] + matrix[5] * local[1] + matrix[9] * local[2],
        matrix[2] * local[0] + matrix[6] * local[1] + matrix[10] * local[2],
      ]);
    });
    return {
      serial: camera.SerialNumber,
      main: camera.SerialNumber === data.main_cam_serial,
      center,
      corners,
      color: colors[index % colors.length],
    };
  });
}

function Scene({ data, referenceSerial }: { data: CalibrationData; referenceSerial: string }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const dragRef = useRef<{ pointerId: number; mode: "rotate" | "pan"; buttonMask: number;
    x: number; y: number; pivot: Point3 } | null>(null);
  const orbitDepth = useRef(0);
  const [dragMode, setDragMode] = useState<"rotate" | "pan" | null>(null);
  const [size, setSize] = useState({ width: 800, height: 540 });
  const [view, setView] = useState(createView);
  const [darkMode, setDarkMode] = useState(() => document.documentElement.dataset.theme === "dark");
  const cameras = useMemo(() => cameraGeometry(data), [data]);
  const referenceMatrix = (data.CAMERAS.find((camera) => camera.SerialNumber === referenceSerial) ?? data.CAMERAS[0]).Extrinsic;
  const radius = useMemo(() => Math.max(1, ...cameras.flatMap((camera) => [camera.center, ...camera.corners])
    .map((point) => Math.hypot(...toReference(point, referenceMatrix)))), [cameras, referenceMatrix]);

  useEffect(() => {
    const root = document.documentElement;
    const observer = new MutationObserver(() => setDarkMode(root.dataset.theme === "dark"));
    observer.observe(root, { attributes: true, attributeFilter: ["data-theme"] });
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const observer = new ResizeObserver(() => setSize({
      width: Math.max(1, canvas.clientWidth),
      height: Math.max(1, canvas.clientHeight),
    }));
    observer.observe(canvas);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const zoom = (event: WheelEvent) => {
      event.preventDefault();
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? canvas.clientHeight : 1);
      setView((current) => ({ ...current, zoom: Math.max(0.45, Math.min(3, current.zoom * Math.exp(-delta * 0.001))) }));
    };
    canvas.addEventListener("wheel", zoom, { passive: false });
    return () => canvas.removeEventListener("wheel", zoom);
  }, []);

  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context || cameras.length === 0) return;
    const ratio = window.devicePixelRatio || 1;
    canvas.width = size.width * ratio;
    canvas.height = size.height * ratio;
    context.setTransform(ratio, 0, 0, ratio, 0, 0);
    context.clearRect(0, 0, size.width, size.height);

    const project = (point: Point3) => {
      const referenced = toReference(point, referenceMatrix);
      return projectPoint(toViewPoint(view, referenced.map((value) => value / radius) as Point3), size, view.zoom);
    };

    context.lineCap = "round";
    const drawLine = (from: Point3, to: Point3, color: string, width = 1) => {
      const a = project(from);
      const b = project(to);
      context.beginPath();
      context.moveTo(a.x, a.y);
      context.lineTo(b.x, b.y);
      context.strokeStyle = color;
      context.lineWidth = width;
      context.stroke();
    };

    cameras.slice().sort((left, right) => project(left.center).z - project(right.center).z).forEach((camera) => {
      const selected = camera.serial === referenceSerial;
      camera.corners.forEach((corner) => drawLine(camera.center, corner, camera.color, selected ? 2.2 : 1.4));
      camera.corners.forEach((corner, index) => drawLine(corner, camera.corners[(index + 1) % 4], camera.color, selected ? 2.2 : 1.4));
      const point = project(camera.center);
      context.beginPath();
      context.arc(point.x, point.y, selected ? 6 : 5, 0, Math.PI * 2);
      context.fillStyle = camera.color;
      context.fill();
      context.font = "600 11px Inter, sans-serif";
      context.fillStyle = darkMode ? "#e4e7e9" : "#26332b";
      const status = `${camera.main ? " · main" : ""}${selected ? " · reference" : ""}`;
      context.fillText(`${camera.serial}${status}`, point.x + 9, point.y - 8);
    });
  }, [cameras, darkMode, radius, referenceMatrix, referenceSerial, size, view]);

  const endDrag = (event: PointerEvent<HTMLCanvasElement>) => {
    if (dragRef.current?.pointerId !== event.pointerId) return;
    dragRef.current = null;
    setDragMode(null);
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return (
    <canvas
      ref={canvasRef}
      className={`calibration-3d-canvas${dragMode ? ` ${dragMode}` : ""}`}
      aria-label="3D camera scene"
      aria-describedby="calibration-3d-controls"
      onContextMenu={(event) => event.preventDefault()}
      onAuxClick={(event) => event.preventDefault()}
      onPointerDown={(event) => {
        const touch = event.pointerType === "touch";
        const mode = touch || event.button === 2 ? "rotate" : event.button === 1 ? "pan" : null;
        if (!mode || dragRef.current) return;
        event.preventDefault();
        const bounds = event.currentTarget.getBoundingClientRect();
        const cursor: [number, number] = [event.clientX - bounds.left, event.clientY - bounds.top];
        const transform = (point: Point3) => toViewPoint(view,
          toReference(point, referenceMatrix).map((value) => value / radius) as Point3);
        const pivot = mode === "rotate" ? pickOrbitCenter(cursor, cameras.map((camera) => ({
          center: transform(camera.center), corners: camera.corners.map(transform),
        })), size, view.zoom, orbitDepth.current) : [0, 0, orbitDepth.current] as Point3;
        orbitDepth.current = pivot[2];
        dragRef.current = { pointerId: event.pointerId, mode, buttonMask: touch ? 1 : mode === "rotate" ? 2 : 4,
          x: event.clientX, y: event.clientY, pivot };
        setDragMode(mode);
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        const drag = dragRef.current;
        if (!drag || drag.pointerId !== event.pointerId) return;
        if (!(event.buttons & drag.buttonMask)) { endDrag(event); return; }
        event.preventDefault();
        const dx = event.clientX - drag.x;
        const dy = event.clientY - drag.y;
        drag.x = event.clientX; drag.y = event.clientY;
        setView((current) => drag.mode === "rotate" ? orbitView(current, dx, dy, drag.pivot)
          : panView(current, dx, dy, size, drag.pivot[2]));
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      onLostPointerCapture={endDrag}
    />
  );
}

export default function Calibration3DDialog({ onClose, version }: { onClose: () => void; version?: number }) {
  const [data, setData] = useState<CalibrationData | null>(null);
  const [referenceSerial, setReferenceSerial] = useState("");
  const [selection, setSelection] = useState(0);
  const [error, setError] = useState("");

  useEffect(() => {
    const closeOnEscape = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", closeOnEscape);
    return () => window.removeEventListener("keydown", closeOnEscape);
  }, [onClose]);

  useEffect(() => {
    const controller = new AbortController();
    setError("");
    apiFetch(latestCalibrationJsonUrl, { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        if (!response.ok) throw new Error(`Could not load calibration (HTTP ${response.status})`);
        return response.json() as Promise<CalibrationData>;
      })
      .then((calibration) => {
        if (controller.signal.aborted) return;
        if (!Array.isArray(calibration.CAMERAS) || calibration.CAMERAS.length === 0) {
          throw new Error("The latest calibration contains no cameras");
        }
        setData(calibration);
        setReferenceSerial(calibration.main_cam_serial ?? calibration.CAMERAS[0].SerialNumber);
      })
      .catch((reason: unknown) => {
        if (!controller.signal.aborted) setError(reason instanceof Error ? reason.message : "Could not load calibration");
      });
    return () => controller.abort();
  }, [version]);

  return (
    <div className="modal-backdrop" role="presentation" onMouseDown={(event) => {
      if (event.target === event.currentTarget) onClose();
    }}>
      <section className="calibration-3d-dialog" role="dialog" aria-modal="true" aria-labelledby="calibration-3d-title">
        <header>
          <div><h2 id="calibration-3d-title">Camera field of view</h2>
            <p id="calibration-3d-controls">Select a camera origin · Touch-drag or right-drag to orbit · Middle-drag to pan · Scroll to zoom</p></div>
          <button className="modal-close" type="button" onClick={onClose} aria-label="Close 3D view"><X size={18} /></button>
        </header>
        {data && (
          <div className="camera-reference-tabs" aria-label="Camera reference frame">
            {data.CAMERAS.map((camera) => (
              <button
                type="button"
                className={referenceSerial === camera.SerialNumber ? "active" : ""}
                aria-pressed={referenceSerial === camera.SerialNumber}
                key={camera.SerialNumber}
                onClick={() => { setReferenceSerial(camera.SerialNumber); setSelection((value) => value + 1); }}
              >
                {camera.SerialNumber}{camera.SerialNumber === data.main_cam_serial ? " · main" : ""}
              </button>
            ))}
          </div>
        )}
        <div className="calibration-3d-stage">
          {!data && !error && <span>Loading latest calibration…</span>}
          {error && <span className="settings-error">{error}</span>}
          {data && <Scene key={selection} data={data} referenceSerial={referenceSerial} />}
        </div>
      </section>
    </div>
  );
}
