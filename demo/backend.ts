import config from "./config.json";
import guideUrl from "../build/modules/MultiCamStudio/content/result.gif?url";
import { demoReadOnlyReason } from "../build/modules/MultiCamStudio/frontend/src/api/runtime";
import { playbackRunning, setPlaybackRunning } from "./playback";

const asset = (path: string) => `${import.meta.env.BASE_URL}${path}`;
export const demoAssetUrl = (path: string) => ({
  "/local-api/calibration/result": asset(config.boardImage),
  "/local-api/calibration/guide": guideUrl,
  "/local-api/single-camera-calibration/guide": guideUrl,
  "/local-api/calibration/latest-json": asset(config.calibration),
}[path] ?? path);
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), {
  status, headers: { "Content-Type": "application/json" },
});
const topic = (serial: string) => `/camera_${serial}/image_raw`;
let savedCalibration: Promise<unknown> | undefined;
let savedHeatmaps: Promise<unknown> | undefined;

function heatmaps() {
  return savedHeatmaps ??= fetch(asset(config.heatmaps), { cache: "no-store" }).then(async (response) => {
    if (!response.ok) return null;
    const summary = await response.json();
    if (!Array.isArray(summary.cameras) || !summary.cameras.length) return null;
    const directory = config.heatmaps.slice(0, config.heatmaps.lastIndexOf("/") + 1);
    return { session: summary.session, cameras: summary.cameras.map((camera: {
      serial: string; file: string; total_frames: number; detected_frames: number;
      corner_observations: number; grid_coverage_pct: number; border_coverage_pct: number;
    }) => ({ serial: camera.serial, url: asset(directory + camera.file),
      totalFrames: camera.total_frames, detectedFrames: camera.detected_frames,
      corners: camera.corner_observations, coveragePercent: camera.grid_coverage_pct,
      borderCoveragePercent: camera.border_coverage_pct })) };
  }).catch(() => null);
}

function calibration() {
  return savedCalibration ??= fetch(asset(config.calibration)).then(async (response) => {
    if (!response.ok) throw new Error("Calibration file is missing");
    const value = await response.json();
    if (!Array.isArray(value.CAMERAS) || !value.CAMERAS.length || value.CAMERAS.some((camera: {
      SerialNumber?: string; Intrinsic?: number[]; Extrinsic?: number[];
    }) => !camera.SerialNumber || camera.Intrinsic?.length !== 9 || camera.Extrinsic?.length !== 16)) {
      throw new Error("Invalid calibration file");
    }
    return value;
  }).catch(() => null);
}

// This adapter never forwards an API call to a server. Even a programmatic
// recording/calibration request is rejected, independently of disabled buttons.
export const demoFetch: typeof fetch = async (input, init) => {
  const request = input instanceof Request ? input : null;
  const url = new URL(request?.url ?? String(input), window.location.href);
  const path = url.pathname;
  const method = (init?.method ?? request?.method ?? "GET").toUpperCase();
  if (init?.signal?.aborted) throw new DOMException("Aborted", "AbortError");
  if (method === "POST" && ["/local-api/camera-stream/start", "/local-api/camera-stream/stop"].includes(path)) {
    setPlaybackRunning(path.endsWith("/start"));
    return json({ requestedRunning: playbackRunning() });
  }
  if (method !== "GET" && method !== "HEAD") return json({ error: demoReadOnlyReason }, 403);
  const running = playbackRunning();
  const logs = Number(url.searchParams.get("after") ?? 0) < 1
    ? [{ id: 1, stream: "stdout", message: "UI demo · prerecorded camera videos. Recording and calibration are disabled." }] : [];
  switch (path) {
    case "/api/cameras": return json({ cameras: config.cameras.map((camera, index) => ({
      id: camera.serial, name: `Camera ${index + 1}`, stream: asset(camera.video), codec: "avc1.42E01E",
      width: config.width, height: config.height, fps: config.fps, topic: topic(camera.serial),
      online: running, ready: true, preview_active: running, input_fps: running ? config.fps : 0,
      stream_fps: running ? config.fps : 0, publisher_count: running ? 1 : 0, error: "", image_error: "",
    })) });
    case "/local-api/camera-stream/status": return json({
      streaming: running, busy: false, serviceAvailable: true, service: "Prerecorded demo", rosDomainId: config.rosDomainId, logs,
    });
    case "/local-api/config": return json({
      calibration: { serial_numbers: config.cameras.map((camera) => camera.serial) },
      ros: { domain: config.rosDomainId, topicTemplate: "/camera_{serial}/image_raw", previewLimit: config.fps, configFile: "demo/config.json" },
    });
    case "/local-api/recorder/config": return json({
      saveDirectory: "/data/recordings", cameras: config.cameras.map((camera) => ({
        serial: camera.serial, topic: topic(camera.serial), online: running,
        width: config.width, height: config.height, inputFps: running ? config.fps : 0,
      })),
      topics: config.cameras.map((camera) => ({ name: topic(camera.serial),
        types: ["sensor_msgs/msg/Image"], camera: true, available: running })),
      topicsError: "", timestamp: "YYYY-MM-DD-HH-mm-ss", timeZone: "local time", syncToleranceMs: 5,
    });
    case "/local-api/recorder/status": return json({
      recording: false, ready: true, session: null, startedAt: null, error: "", calibrationRunning: false,
      frameCapturing: false, frameSession: null, frameError: "", progress: null, logs,
    });
    case "/local-api/calibration/live":
    case "/local-api/hand-eye-calibration/live":
    case "/local-api/stereo-camera-calibration/live":
    case "/local-api/single-camera-calibration/live": return json({ session: null, cameras: config.cameras
      .filter((camera) => path === '/local-api/calibration/live' || url.searchParams.getAll('topic').includes(topic(camera.serial)))
      .map((camera) => ({ serial: camera.serial, topic: topic(camera.serial), online: running, videoUrl: asset(camera.video), coverage: null })) });
    case "/local-api/single-camera-calibration/status": return json({
      running: false, captureStartsAt: null, serverTime: Date.now(), topic: null, heatmaps: null,
      stages: { capture: "pending", calibrate: "pending", validate: "pending" }, sessionDirectory: null,
      result: null, logs,
    });
    case "/local-api/single-camera-calibration/latest-json": return json({ error: "No single-camera calibration in the demo." }, 404);
    case "/local-api/calibration/status": return json({
      running: false, captureStartsAt: null, serverTime: Date.now(),
      heatmaps: await heatmaps(),
      stages: { capture: "pending", calibrate: "pending", validate: "pending" }, sessionDirectory: null,
      result: { success: true, error: "", resultAvailable: true, finishedAt: 0 }, logs,
    });
    case "/local-api/calibration/latest-json": {
      const value = await calibration();
      return value ? json(value) : json({ error: `Add a valid calibration JSON at demo/${config.calibration}.` }, 404);
    }
    case "/local-api/eye-trackers/status": return json({ trackers: [], refreshIntervalMs: 10000, checkedAt: Date.now() });
    default: return json({ error: "This service is unavailable in the static demo." }, 404);
  }
};
