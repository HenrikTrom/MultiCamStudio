import { apiFetch, assetUrl, demoMode, demoReadOnlyReason } from "../api/runtime";
import { useEffect, useRef, useState } from "react";
import { Box, Check, ChevronRight, CircleX, Copy, Image, LoaderCircle, Play } from "lucide-react";
import { calibrationCommand, getCalibrationStatus, calibrationResultUrl,
  latestCalibrationJsonUrl, makeLog, type CalibrationStatus, type CalibrationStage, type LogEntry } from "../api/backend";
import CalibrationMonitor from "./CalibrationMonitor";
import CalibrationCaptureProgress from "./CalibrationCaptureProgress";
import LogPanel from "./LogPanel";
import CalibrationHeatmaps from "./CalibrationHeatmaps";
import Calibration3DDialog from "./Calibration3DDialog";
import { CameraControls, useCameraService } from "./CameraService";
import ActionError from "./ActionError";
import { copyText } from "../clipboard";
import ValidationImageDialog from "./ValidationImageDialog";

const stages: Array<{ id: CalibrationStage; label: string }> = [
  { id: "capture", label: "Record" }, { id: "calibrate", label: "Calibrate" }, { id: "validate", label: "Validate" },
];
const delayStorageKey = "multicamstudio-calibration-delay";
const validationStorageKey = "multicamstudio-calibration-validate";
const validDelay = (value: number) => Number.isInteger(value) && value >= 0 && value <= 300;

function ReprojectionLegend({ colors }: { colors: Array<{ serial: string; color: string }> }) {
  return <span className="reprojection-legend" aria-label="Reprojection camera colors">{colors.map(({ serial, color }) =>
    <span key={serial}><i style={{ backgroundColor: color }} aria-hidden="true" />{serial}</span>)}</span>;
}

export default function CalibrationPage() {
  const { captureError } = useCameraService();
  const [status, setStatus] = useState<CalibrationStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [latestAvailable, setLatestAvailable] = useState(false);
  const [previewMissing, setPreviewMissing] = useState(false);
  const [expandedPreview, setExpandedPreview] = useState<{
    views: Array<{ src: string; title: string }>; initialIndex: number;
  } | null>(null);
  const [show3D, setShow3D] = useState(false);
  const [copied, setCopied] = useState(false);
  const [validateAfterCalibration, setValidateAfterCalibration] = useState(() => {
    try { return window.localStorage.getItem(validationStorageKey) !== "false"; }
    catch { return true; }
  });
  const [captureDelay, setCaptureDelay] = useState(() => {
    try {
      const saved = window.localStorage.getItem(delayStorageKey);
      if (saved !== null && validDelay(Number(saved))) return Number(saved);
    } catch { /* Use the default if browser storage is unavailable. */ }
    return 10;
  });
  const [countdown, setCountdown] = useState<number | null>(null);
  const countdownDeadline = useRef<number | null>(null);
  const after = useRef(0);
  const applyStatus = (value: CalibrationStatus) => {
    setStatus(value);
    const remaining = value.running && value.captureStartsAt != null
      ? Math.max(0, value.captureStartsAt - value.serverTime) : null;
    countdownDeadline.current = remaining === null ? null : performance.now() + remaining;
    setCountdown(remaining === null ? null : Math.ceil(remaining / 1000));
  };
  useEffect(() => {
    if (!validDelay(captureDelay)) return;
    try { window.localStorage.setItem(delayStorageKey, String(captureDelay)); }
    catch { /* The setting still works for this visit. */ }
  }, [captureDelay]);
  useEffect(() => {
    try { window.localStorage.setItem(validationStorageKey, String(validateAfterCalibration)); }
    catch { /* The option still works for this visit. */ }
  }, [validateAfterCalibration]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (countdownDeadline.current !== null)
        setCountdown(Math.max(0, Math.ceil((countdownDeadline.current - performance.now()) / 1000)));
    }, 100);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    let active = true;
    let timer: number;
    const poll = async () => {
      try {
        const value = await getCalibrationStatus(after.current);
        const available = (await apiFetch(latestCalibrationJsonUrl, { method: "HEAD", cache: "no-store" })).ok;
        if (!active) return;
        setConnectionError(""); applyStatus(value); setLatestAvailable(available);
        if (value.logs.length) {
          after.current = value.logs[value.logs.length - 1].id;
          setLogs((current) => [...current, ...value.logs.map((line) => makeLog(line.id, line.message,
            line.stream === "stderr" ? "warning" : "info"))].slice(-2000));
        }
      } catch (reason) { if (active) setConnectionError(reason instanceof Error ? reason.message : "Calibration service unavailable"); }
      finally { if (active) timer = window.setTimeout(() => void poll(), 1000); }
    };
    void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, []);
  const command = async (action: "run" | "validate" | "cancel") => {
    if (demoMode) { setError(demoReadOnlyReason); return; }
    if (action !== "cancel" && captureError) {
      setError(`Cannot ${action === "run" ? "run calibration" : "run quick validation"}: ${captureError}`);
      return;
    }
    setBusy(true); setError(""); setCopied(false);
    try {
      await calibrationCommand(action, action === "run" ? captureDelay : undefined, validateAfterCalibration);
      applyStatus(await getCalibrationStatus());
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Calibration command failed"); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    setError(""); setCopied(false);
    try {
      const response = await apiFetch(latestCalibrationJsonUrl);
      if (!response.ok) throw new Error("No calibration available");
      await copyText(await response.text()); setCopied(true);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not copy calibration"); }
  };
  const running = busy || status?.running;
  const runError = demoMode ? demoReadOnlyReason : captureError ? `Cannot run calibration: ${captureError}` : "";
  const validationError = demoMode ? demoReadOnlyReason : captureError ? `Cannot run quick validation: ${captureError}` : "";
  const showCountdown = Boolean(status?.running && status.captureStartsAt != null && countdown && countdown > 0);
  const duplicatePreview = status?.result?.previewKind === "duplicate-markers";
  const previewColors = !duplicatePreview ? status?.result?.report?.camera_colors ?? [] : [];
  const previewViews = !duplicatePreview ? status?.result?.report?.preview_views ?? [] : [];
  const previewVersion = status?.result?.finishedAt ?? 0;
  const viewUrl = (serial: string, size: "hd" | "thumbnail") => assetUrl(
    `/local-api/calibration/views/${encodeURIComponent(serial)}?size=${size}&v=${previewVersion}`);
  return <div className="page">
    <header className="page-header"><div><p className="eyebrow">Lens alignment</p><h1>Multi Camera Calibration</h1>
      <p>Capture synchronized images, solve camera parameters, and validate against live ROS images.</p></div><CameraControls /></header>
    {(error || connectionError) && <p className="settings-error" role="alert">{error || connectionError}</p>}
    <section className={`step-strip surface${showCountdown ? " counting-down" : ""}`}>
      {stages.map((stage, index) => {
        const state = status?.stages[stage.id] ?? "pending";
        return <div className="step" key={stage.id}><span className={`step-number ${state}`}>
          {state === "running" ? <LoaderCircle className="stage-spinner" size={15} /> : state === "success" ? <Check size={15} /> : state === "error" ? <CircleX size={15} /> : `0${index + 1}`}
        </span><div><strong>{stage.label}</strong><small>{state}</small></div>
          {index === 0 && <CalibrationCaptureProgress status={status} countdown={countdown} />}
          {index < 2 && <ChevronRight size={17} />}</div>;
      })}
      <div className="quick-validation-action"><button className="primary-button capture-button calibration-start-button"
        disabled={Boolean(running) || !(status?.validationAvailable ?? latestAvailable) || Boolean(validationError)}
        aria-describedby={validationError ? "validation-topic-error" : undefined} title={validationError || undefined}
        onClick={() => void command("validate")}><Check size={18} />Quick validation</button>
        <small>{status?.validationUsesCandidate ? "Retry the last solved calibration using a new synchronized image set." : "Check the latest calibration using a new synchronized image set."}</small>
        <ActionError id="validation-topic-error" message={validationError} subtle={demoMode} /></div>
    </section>
    <div className="two-column-layout">
      <section className="surface settings-card">
        <CalibrationMonitor session={status?.sessionDirectory} captureProgress={<CalibrationCaptureProgress status={status} countdown={countdown} />} />
        <p className="recorder-note">All cameras must deliver RGB8 images at the same resolution. After the countdown, synchronized image sets are saved at least 0.5 seconds apart.</p>
        {status?.captureProgress && status.running && <p className="recorder-note">Captured {status.captureProgress.frames} / {status.captureProgress.target_frames} synchronized image sets.</p>}
        <div className="form-stack calibration-delay">
          <label>Capture delay (seconds)<input type="number" min="0" max="300" step="1"
            value={Number.isNaN(captureDelay) ? "" : captureDelay} disabled={demoMode || Boolean(running)}
            aria-invalid={!validDelay(captureDelay)} aria-describedby="capture-delay-hint"
            onChange={(event) => setCaptureDelay(event.currentTarget.valueAsNumber)} /></label>
          <small id="capture-delay-hint" className={validDelay(captureDelay) ? "recorder-note" : "settings-error"}>
            {validDelay(captureDelay) ? "Time to get into position. Set 0 to skip the delay. Quick validation starts immediately."
              : "Enter a whole number between 0 and 300 seconds."}</small>
        </div>
        <label className="calibration-validation-option"><input type="checkbox" checked={validateAfterCalibration}
          disabled={demoMode || Boolean(running)} onChange={(event) => setValidateAfterCalibration(event.currentTarget.checked)} />
          <span>Validate after calibration</span></label>
        <p className="recorder-note">{validateAfterCalibration
          ? "Keep the board visible to every camera for the live validation after capture."
          : "Skip the live check when the board cannot be seen by every camera. The computed calibration will be available in the 3D view and clipboard."}</p>
        <button className="primary-button capture-button full calibration-start-button" disabled={Boolean(running) || !status || !validDelay(captureDelay) || Boolean(runError)}
          aria-describedby={runError ? "calibration-topic-error" : undefined} title={runError || undefined}
          onClick={() => void command("run")}><Play size={18} />{showCountdown ? "Preparing capture…" : running ? "Calibration running…" : "Record and Calibrate"}</button>
        <ActionError id="calibration-topic-error" message={runError} subtle={demoMode} />
        {status?.running && <button className="secondary-button full" disabled={busy} onClick={() => void command("cancel")}>Cancel calibration</button>}
        {status?.sessionDirectory && <p className="recorder-note">Session: <code>{status.sessionDirectory}</code></p>}
      </section>
      <section className="surface preview-card">
        <div className="section-title"><div className="title-icon"><Image size={19} /></div><div><h2>Validation preview</h2><p>{duplicatePreview
          ? "Red boxes: duplicate marker IDs · Click the preview to enlarge"
          : status?.result?.validation === "skipped" ? "Live validation was skipped for this calibration."
          : previewViews.length ? "Circles: detected · Cross colors: board pose from each camera · Click a view for HD and zoom"
            : status?.result?.report?.camera_colors?.length ? "Circles: detected · Colored crosses: reprojected" : "Green: detected corners · Red: reprojected corners"}</p></div></div>
        {previewMissing && demoMode ? <div className="validation-preview"><p>Add the calibrated board image configured in demo/config.json.</p></div> : status?.result?.resultAvailable && !status.running ? previewViews.length > 0
          ? <div className="validation-view-grid">{previewViews.map(({ serial }, index) => <button key={serial} type="button"
            className="validation-camera-view expandable" aria-label={`Enlarge validation for camera ${serial}`}
            onClick={() => setExpandedPreview({ initialIndex: index, views: previewViews.map(({ serial }) => ({
              src: viewUrl(serial, "hd"), title: `Camera ${serial} · Validation`,
            })) })}>
            <img className="calibration-result" src={viewUrl(serial, "thumbnail")} alt={`Camera ${serial}: back-projections from all camera views`} />
            <strong>Camera {serial}</strong>
          </button>)}</div>
          : <button className="validation-preview expandable" aria-label="Enlarge validation preview"
            onClick={() => setExpandedPreview({ initialIndex: 0,
              views: [{ src: `${assetUrl(calibrationResultUrl)}?v=${previewVersion}`, title: "Validation preview" }] })}>
          <img className="calibration-result" src={`${assetUrl(calibrationResultUrl)}?v=${previewVersion}`} alt={duplicatePreview
            ? "Validation camera images with duplicate marker IDs highlighted in red"
            : "Calibration reprojection for each camera"} onError={() => setPreviewMissing(true)} />
        </button> : <div className="validation-preview"><p>{status?.result?.validation === "skipped"
          ? "Validation skipped. Use Quick validation whenever the board is visible to every camera."
          : running ? (status?.validationEnabled === false ? "Validation is disabled for this capture." : "Waiting for validation…")
            : "Run calibration or quick validation to check the result."}</p></div>}
        {!duplicatePreview && !status?.running && status?.result?.resultAvailable && Boolean(status.result.report?.camera_colors?.length) &&
          <ReprojectionLegend colors={previewColors} />}
        {!demoMode && !duplicatePreview && !status?.running && status?.result?.resultAvailable && previewViews.length === 0 &&
          <p className="recorder-note">Run Quick validation to generate individual HD camera views for this saved calibration.</p>}
        {status?.result && !status.running && !(demoMode && previewMissing) && <p className={status.result.success ? "settings-success" : "settings-error"} role="status">
          {status.result.success ? (demoMode ? "Saved calibration preview · UI demo" : status.result.validation === "skipped"
            ? "Calibration computed. Validation skipped." : "Calibration validation passed.") : status.result.error}
        </p>}
        {status?.result?.report && <p className="recorder-note">Mean triangulated reprojection error: {status.result.report.mean_reprojection_error_px.toFixed(2)} px · {status.result.report.points} shared corners</p>}
        <div className="calibration-result-actions">
          <button className="secondary-button" disabled={!latestAvailable || Boolean(running)} onClick={() => setShow3D(true)}><Box size={15} />3D view</button>
          {demoMode && !latestAvailable && <small className="recorder-note">Add a valid calibration JSON configured in demo/config.json to enable the 3D view.</small>}
          <button className="secondary-button" disabled={!latestAvailable || Boolean(running)} onClick={() => void copy()}><Copy size={15} />{copied ? "Copied" : "Copy calibration"}</button>
        </div>
      </section>
    </div>
    <CalibrationHeatmaps heatmaps={status?.heatmaps} />
    <LogPanel title="Calibration output" logs={logs} onClear={() => setLogs([])} />
    {expandedPreview && <ValidationImageDialog views={expandedPreview.views} initialIndex={expandedPreview.initialIndex}
      legend={previewColors.length > 0 ? <ReprojectionLegend colors={previewColors} /> : undefined}
      onClose={() => setExpandedPreview(null)} />}
    {show3D && <Calibration3DDialog version={status?.result?.finishedAt} onClose={() => setShow3D(false)} />}
  </div>;
}
