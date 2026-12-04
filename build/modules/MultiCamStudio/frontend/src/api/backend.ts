import { apiFetch } from "./runtime";
export type Camera = {
  id: string;
  name: string;
  source: string;
  resolution: string;
  fps: number;
  codec: string;
  width: number;
  height: number;
  topic: string;
  online: boolean;
  ready: boolean;
  previewActive: boolean;
  inputFps: number;
  streamFps: number;
  publisherCount: number;
  error: string;
  imageError: string;
  inactivityTimeoutMs?: number;
};

export type LogEntry = {
  id: number;
  time: string;
  timestamp: number;
  level: "info" | "success" | "warning";
  message: string;
};

type CameraResponse = {
  offline_timeout_seconds?: number;
  cameras: Array<{
    id: string; name: string; stream: string; codec: string;
    width: number; height: number; fps: number; topic: string;
    online: boolean; ready: boolean; preview_active: boolean;
    input_fps: number; stream_fps: number; publisher_count: number;
    error: string; image_error: string;
  }>;
};

export async function loadCameras(): Promise<Camera[]> {
  const response = await apiFetch("/api/cameras", { cache: "no-store" });
  if (!response.ok) throw new Error(`Camera service returned HTTP ${response.status}`);
  const payload = (await response.json()) as CameraResponse;
  return payload.cameras.map((camera) => ({
    id: camera.id, name: camera.name, source: camera.stream, codec: camera.codec,
    resolution: camera.width ? `${camera.width} × ${camera.height}` : "Waiting for image",
    fps: camera.fps, width: camera.width, height: camera.height,
    topic: camera.topic, online: camera.online, ready: camera.ready,
    previewActive: camera.preview_active, inputFps: camera.input_fps,
    streamFps: camera.stream_fps, publisherCount: camera.publisher_count,
    error: camera.error, imageError: camera.image_error,
    inactivityTimeoutMs: (payload.offline_timeout_seconds ?? 3) * 1000,
  }));
}

async function changeCameraStream(action: "start" | "stop") {
  const response = await apiFetch(`/local-api/camera-stream/${action}`, { method: "POST" });
  const payload = await response.json() as { requestedRunning?: boolean; error?: string };
  if (!response.ok) throw new Error(payload.error ?? `Could not ${action} cameras`);
  return Boolean(payload.requestedRunning);
}

export const startCameraStream = () => changeCameraStream("start");
export const stopCameraStream = () => changeCameraStream("stop");

export type ProcessLogLine = {
  id: number;
  stream: "stdout" | "stderr";
  message: string;
};

export type EyeTrackerStatus = {
  trackers: Array<{ name: string; endpoint: string; connected: boolean; message: string }>;
  refreshIntervalMs: number;
  checkedAt: number;
};

export async function getEyeTrackerStatus(): Promise<EyeTrackerStatus> {
  const response = await apiFetch("/local-api/eye-trackers/status", { cache: "no-store" });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? "Could not check eye trackers");
  return payload as EyeTrackerStatus;
}

export async function getRecorderConfig() {
  const response = await apiFetch("/local-api/recorder/config", { cache: "no-store" });
  if (!response.ok) throw new Error("Could not load camera and save-directory settings");
  return response.json() as Promise<{
    saveDirectory: string; cameras: Array<{ serial: string; topic: string; online: boolean; width: number; height: number; inputFps: number }>;
    topics: Array<{ name: string; types: string[]; camera: boolean; available: boolean }>;
    topicsError: string; timestamp: string; timeZone: string; syncToleranceMs: number;
  }>;
}

export async function getCameraStreamStatus(after = 0) {
  const response = await apiFetch(`/local-api/camera-stream/status?after=${after}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`Camera stream status returned HTTP ${response.status}`);
  return response.json() as Promise<{ streaming: boolean; busy: boolean; service: string;
    serviceAvailable: boolean; rosDomainId: string; logs: ProcessLogLine[] }>;
}

export async function getRecorderStatus(after = 0) {
  const response = await apiFetch(`/local-api/recorder/status?after=${after}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`Recorder status returned HTTP ${response.status}`);
  return response.json() as Promise<{
    recording: boolean;
    ready: boolean;
    session: { name: string; saveDirectory: string; outputDirectory: string; topics: string[] } | null;
    startedAt: number | null;
    error: string;
    calibrationRunning: boolean;
    frameCapturing: boolean; frameSession: FrameSession | null; frameError: string;
    progress: { bytes_written?: number; message_count?: number; status: string } | null;
    logs: ProcessLogLine[];
  }>;
}

export type FrameSession = { name: string; saveDirectory: string; outputDirectory: string; width: number; height: number };

async function changeRecorder<T>(action: "start" | "stop" | "frame", values: object = {}): Promise<T> {
  const response = await apiFetch(`/local-api/recorder/${action}`, {
    method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(values),
  });
  const payload = await response.json();
  if (!response.ok) throw new Error(payload.error ?? `Could not ${action} recorder`);
  return payload as T;
}
export const startRecorder = (saveDirectory: string, topics: string[]) => changeRecorder("start", { saveDirectory, topics });
export const stopRecorder = () => changeRecorder("stop");
export const recordFrame = (saveDirectory: string) => changeRecorder<FrameSession>("frame", { saveDirectory });

export type CalibrationResult = {
  success: boolean;
  exitCode?: number | null;
  resultAvailable: boolean;
};

type CalibrationStreamEvent =
  | { type: "log"; stream: "stdout" | "stderr"; message: string }
  | { type: "stage"; stage: CalibrationStage; state: CalibrationStageState }
  | ({ type: "complete" } & CalibrationResult);

export type CalibrationStage = "capture" | "calibrate" | "validate";
export type CalibrationStageState = "pending" | "running" | "success" | "error" | "skipped";

async function runCalibrationProcess(
  endpoint: string,
  onLog: (message: string, stream: "stdout" | "stderr") => void,
  onStage: (stage: CalibrationStage, state: CalibrationStageState) => void,
): Promise<CalibrationResult> {
  const response = await apiFetch(endpoint, { method: "POST" });
  if (!response.ok) {
    const value = await response.json();
    throw new Error(value.error ?? "Could not start calibration");
  }
  let after = 0;
  while (true) {
    const state = await getCalibrationStatus(after);
    state.logs.forEach((entry) => { onLog(entry.message, entry.stream); after = entry.id; });
    (Object.entries(state.stages) as Array<[CalibrationStage, CalibrationStageState]>).forEach(([stage, status]) => onStage(stage, status));
    if (!state.running && state.result) return { success: state.result.success,
      resultAvailable: state.result.resultAvailable, exitCode: state.result.success ? 0 : 1 };
    await new Promise((done) => window.setTimeout(done, 500));
  }
}

export function runCalibration(
  onLog: (message: string, stream: "stdout" | "stderr") => void,
  onStage: (stage: CalibrationStage, state: CalibrationStageState) => void,
) {
  return runCalibrationProcess("/local-api/calibration/run", onLog, onStage);
}

export function runValidation(
  onLog: (message: string, stream: "stdout" | "stderr") => void,
  onStage: (stage: CalibrationStage, state: CalibrationStageState) => void,
) {
  return runCalibrationProcess("/local-api/calibration/validate", onLog, onStage);
}

export const calibrationResultUrl = "/local-api/calibration/result";
export const calibrationGuideUrl = "/local-api/calibration/guide";
export const latestCalibrationJsonUrl = "/local-api/calibration/latest-json";

export type SystemStatus = {
  cpuPercent: number | null;
  ramUsedBytes: number | null;
  ramTotalBytes: number | null;
  updatedAt: number | null;
};
export async function getSystemStatus(signal: AbortSignal): Promise<SystemStatus> {
  const response = await apiFetch("/local-api/system/status", { cache: "no-store", signal });
  if (!response.ok) throw new Error("Workstation usage unavailable");
  return response.json();
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export type SettingsDocuments = {
  calibration: JsonValue;
  camera: JsonValue;
};

type SettingsError = { error?: string; details?: string[] };

export async function loadSettings(): Promise<SettingsDocuments> {
  const response = await apiFetch("/local-api/settings");
  const payload = await response.json() as SettingsDocuments & SettingsError;
  if (!response.ok) throw new Error(payload.error ?? `Settings service returned HTTP ${response.status}`);
  return payload;
}

export async function saveSettings(settings: SettingsDocuments): Promise<void> {
  const response = await apiFetch("/local-api/settings", {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(settings),
  });
  const payload = await response.json() as SettingsError;
  if (!response.ok) {
    const details = payload.details?.length ? `\n${payload.details.join("\n")}` : "";
    throw new Error(`${payload.error ?? `Settings service returned HTTP ${response.status}`}${details}`);
  }
}

export const now = () =>
  new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  }).format(new Date());

export const makeLog = (
  id: number,
  message: string,
  level: LogEntry["level"] = "info",
): LogEntry => ({ id, message, level, time: now(), timestamp: Date.now() });

export type CalibrationStatus = {
  validationEnabled?: boolean;
  validationAvailable?: boolean;
  validationUsesCandidate?: boolean;
  running: boolean;
  captureStartsAt: number | null;
  serverTime: number;
  stages: Record<CalibrationStage, CalibrationStageState>;
  sessionDirectory: string | null;
  captureProgress?: { frames: number; target_frames: number };
  heatmaps?: { session: string; cameras: Array<{ serial: string; url: string;
    totalFrames: number; detectedFrames: number; corners: number;
    coveragePercent: number; borderCoveragePercent: number }> } | null;
  result: { success: boolean; error: string; resultAvailable: boolean; finishedAt?: number;
    validation?: "passed" | "skipped";
    previewKind?: "duplicate-markers";
    report?: { mean_reprojection_error_px: number; max_reprojection_error_px: number; points: number;
      preview_views?: Array<{ serial: string; file: string; thumbnail_file: string }>;
      camera_colors?: Array<{ serial: string; color: string }> } } | null;
  logs: ProcessLogLine[];
};
export async function getCalibrationStatus(after = 0): Promise<CalibrationStatus> {
  const response = await apiFetch(`/local-api/calibration/status?after=${after}`, { cache: "no-store" });
  if (!response.ok) throw new Error("Calibration service unavailable");
  return response.json();
}
export async function calibrationCommand(action: "run" | "validate" | "cancel", delaySeconds?: number, validate = true) {
  const response = await apiFetch(`/local-api/calibration/${action}`, { method: "POST",
    headers: { "Content-Type": "application/json" },
    body: action === "run" ? JSON.stringify({ delaySeconds, validate }) : undefined });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? "Calibration command failed");
  return value;
}

export const singleCalibrationJsonUrl = "/local-api/single-camera-calibration/latest-json";
export const singleCalibrationModels = [
  { id: "plumb_bob", label: "Brown–Conrady · 5 coefficients" },
  { id: "rational_polynomial", label: "Rational polynomial · 8 coefficients" },
  { id: "equidistant", label: "Fisheye / equidistant · 4 coefficients" },
] as const;
export type DistortionModel = typeof singleCalibrationModels[number]["id"];
export type IntrinsicReport = {
  distortion_model?: DistortionModel;
  rms_reprojection_error_px?: number;
  mean_reprojection_error_px: number; max_reprojection_error_px: number; points: number;
  used_frames?: number; total_frames?: number; skipped_frames?: number;
  image_errors?: Array<{ frame: number; file: string; points: number; status: "evaluated" | "skipped";
    reason?: string; rms_reprojection_error_px?: number; mean_reprojection_error_px?: number;
    max_reprojection_error_px?: number }>;
};
export type SingleCalibrationStatus = Omit<CalibrationStatus, "result"> & {
  topic: string | null; distortionModel?: DistortionModel;
  result: (Omit<NonNullable<CalibrationStatus["result"]>, "report"> & { report?: IntrinsicReport }) | null;
};
export async function getSingleCalibrationStatus(after = 0): Promise<SingleCalibrationStatus> {
  const response = await apiFetch(`/local-api/single-camera-calibration/status?after=${after}`, { cache: "no-store" });
  if (!response.ok) throw new Error("Single-camera calibration service unavailable");
  return response.json();
}
export async function singleCalibrationCommand(action: "run" | "cancel", topic?: string, delaySeconds?: number, distortionModel: DistortionModel = "plumb_bob") {
  const response = await apiFetch(`/local-api/single-camera-calibration/${action}`, { method: "POST",
    headers: { "Content-Type": "application/json" }, body: JSON.stringify({ topic, delaySeconds, distortionModel }) });
  const value = await response.json();
  if (!response.ok) throw new Error(value.error ?? "Single-camera calibration command failed");
  return value;
}
