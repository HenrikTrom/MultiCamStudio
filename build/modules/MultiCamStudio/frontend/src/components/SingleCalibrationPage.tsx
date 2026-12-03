import { useEffect, useRef, useState } from "react";
import { Camera, Check, ChevronRight, CircleX, Copy, LoaderCircle, Play } from "lucide-react";
import { apiFetch, demoMode, demoReadOnlyReason } from "../api/runtime";
import { getRecorderConfig, getSingleCalibrationStatus, makeLog,
  singleCalibrationCommand, singleCalibrationJsonUrl, singleCalibrationModels, type DistortionModel, type LogEntry, type SingleCalibrationStatus } from "../api/backend";
import { CameraControls, useCameraService } from "./CameraService";
import CalibrationHeatmaps from "./CalibrationHeatmaps";
import ReprojectionReport from "./ReprojectionReport";
import CalibrationTopicSelect from "./CalibrationTopicSelect";
import CalibrationMonitor from "./CalibrationMonitor";
import CalibrationCaptureProgress from "./CalibrationCaptureProgress";
import LogPanel from "./LogPanel";
import ActionError from "./ActionError";
import { copyText } from "../clipboard";

const delayKey = "multicamstudio-single-calibration-delay";
const modelKey = "multicamstudio-single-calibration-model";
const topicKey = "multicamstudio-single-calibration-topic";
const validDelay = (value: number) => Number.isInteger(value) && value >= 0 && value <= 300;
const stored = (key: string) => { try { return window.localStorage.getItem(key); } catch { return null; } };
const stages = [{ id: "capture", label: "Record" }, { id: "calibrate", label: "Calibrate" }] as const;

export default function SingleCalibrationPage() {
  const { cameras } = useCameraService();
  const [status, setStatus] = useState<SingleCalibrationStatus | null>(null);
  const [config, setConfig] = useState<Awaited<ReturnType<typeof getRecorderConfig>> | null>(null);
  const [topic, setTopic] = useState(() => stored(topicKey) ?? "");
  const [distortionModel, setDistortionModel] = useState<DistortionModel>(() => {
    const saved = stored(modelKey);
    return singleCalibrationModels.find((model) => model.id === saved)?.id ?? "plumb_bob";
  });
  const [captureDelay, setCaptureDelay] = useState(() => {
    const saved = stored(delayKey);
    return saved !== null && validDelay(Number(saved)) ? Number(saved) : 10;
  });
  const [busy, setBusy] = useState(false);
  const [latestAvailable, setLatestAvailable] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState("");
  const [connectionError, setConnectionError] = useState("");
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [countdown, setCountdown] = useState<number | null>(null);
  const after = useRef(0);
  const localLogId = useRef(-1);
  const deadline = useRef<number | null>(null);
  const applyStatus = (value: SingleCalibrationStatus) => {
    setStatus(value);
    if (value.running && value.topic) setTopic(value.topic);
    if (value.running && value.distortionModel) setDistortionModel(value.distortionModel);
    const remaining = value.running && value.captureStartsAt !== null
      ? Math.max(0, value.captureStartsAt - value.serverTime) : null;
    deadline.current = remaining === null ? null : performance.now() + remaining;
    setCountdown(remaining === null ? null : Math.ceil(remaining / 1000));
  };
  const reportError = (reason: unknown) => {
    const message = reason instanceof Error ? reason.message : "Single-camera calibration failed";
    setError(message);
    setLogs((current) => [...current, makeLog(localLogId.current--, message, "warning")].slice(-2000));
  };
  useEffect(() => {
    try {
      window.localStorage.setItem(modelKey, distortionModel);
      if (topic) window.localStorage.setItem(topicKey, topic);
      if (validDelay(captureDelay)) window.localStorage.setItem(delayKey, String(captureDelay));
    } catch { /* Settings still work for this visit. */ }
  }, [captureDelay, topic, distortionModel]);
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (deadline.current !== null) setCountdown(Math.max(0, Math.ceil((deadline.current - performance.now()) / 1000)));
    }, 100);
    return () => window.clearInterval(timer);
  }, []);
  useEffect(() => {
    let active = true;
    let timer: number;
    const poll = async () => {
      try {
        const [value, sources, latest] = await Promise.all([
          getSingleCalibrationStatus(after.current), getRecorderConfig(),
          apiFetch(singleCalibrationJsonUrl, { method: "HEAD", cache: "no-store" }),
        ]);
        if (!active) return;
        applyStatus(value); setConfig(sources); setLatestAvailable(latest.ok); setConnectionError("");
        setTopic((current) => current || value.topic || sources.topics.find((entry) => entry.types.includes("sensor_msgs/msg/Image"))?.name || "");
        if (value.logs.length) {
          after.current = value.logs[value.logs.length - 1].id;
          setLogs((current) => [...current, ...value.logs.map((line) => makeLog(line.id, line.message,
            line.stream === "stderr" ? "warning" : "info"))].slice(-2000));
        }
      } catch (reason) {
        if (active) setConnectionError(reason instanceof Error ? reason.message : "Calibration service unavailable");
      } finally { if (active) timer = window.setTimeout(() => void poll(), 1000); }
    };
    void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, []);
  const topics = config?.topics.filter((entry) => entry.types.includes("sensor_msgs/msg/Image")) ?? [];
  const selected = topics.find((entry) => entry.name === topic);
  const monitored = cameras.find((camera) => camera.topic === topic) ?? config?.cameras.find((camera) => camera.topic === topic);
  const runError = demoMode ? demoReadOnlyReason : !topic ? "Select a camera image topic."
    : !selected ? "The selected image topic is unavailable. Select another topic."
      : monitored && !monitored.online ? `Offline ROS 2 image topic: ${topic}. Start this camera before calibration.`
        : !selected.available && !monitored?.online ? `No publisher discovered for ${topic}.` : "";
  const running = Boolean(busy || status?.running);
  const showCountdown = Boolean(status?.running && status.captureStartsAt !== null && countdown && countdown > 0);
  const command = async (action: "run" | "cancel") => {
    if (action === "run" && (runError || !validDelay(captureDelay))) {
      reportError(new Error(runError || "Enter a whole number between 0 and 300 seconds.")); return;
    }
    setBusy(true); setError(""); setCopied(false);
    try {
      await singleCalibrationCommand(action, topic, captureDelay, distortionModel);
      applyStatus(await getSingleCalibrationStatus());
    } catch (reason) { reportError(reason); }
    finally { setBusy(false); }
  };
  const copy = async () => {
    setError(""); setCopied(false);
    try {
      const response = await apiFetch(singleCalibrationJsonUrl, { cache: "no-store" });
      if (!response.ok) throw new Error("No single-camera calibration is available");
      await copyText(await response.text()); setCopied(true);
    } catch (reason) { reportError(reason); }
  };
  return <div className="page">
    <header className="page-header"><div><p className="eyebrow">Lens alignment</p><h1>Single Camera Calibration</h1>
      <p>Capture PNG images from one ROS camera topic and solve its lens parameters.</p></div><CameraControls /></header>
    {(error || connectionError) && <p className="settings-error" role="alert">{error || connectionError}</p>}
    <section className={`step-strip surface${showCountdown ? " counting-down" : ""}`} aria-label="Single-camera calibration progress">
      {stages.map((stage, index) => {
        const state = status?.stages[stage.id] ?? "pending";
        return <div className="step" key={stage.id}><span className={`step-number ${state}`}>
          {state === "running" ? <LoaderCircle className="stage-spinner" size={15} /> : state === "success" ? <Check size={15} />
            : state === "error" ? <CircleX size={15} /> : `0${index + 1}`}
        </span><div><strong>{stage.label}</strong><small>{state}</small></div>
          {index === 0 && <CalibrationCaptureProgress status={status} countdown={countdown} />}
          {index === 0 && <ChevronRight size={17} />}</div>;
      })}
    </section>
    <div className="two-column-layout">
      <section className="surface settings-card">
        <div className="section-title"><div className="title-icon"><Camera size={19} /></div><div><h2>Capture settings</h2>
          <p>Uses the same ChArUco target, frame count, and capture spacing as multi-camera calibration.</p></div></div>
        <div className="form-stack">
          <label>Distortion model<select aria-label="Distortion model" value={distortionModel} disabled={running || demoMode}
            onChange={(event) => setDistortionModel(event.target.value as DistortionModel)}>
            {singleCalibrationModels.map((model) => <option key={model.id} value={model.id}>{model.label}</option>)}
          </select></label>
          <label>Capture delay (seconds)<input type="number" min="0" max="300" step="1"
            value={Number.isNaN(captureDelay) ? "" : captureDelay} disabled={running || demoMode}
            aria-invalid={!validDelay(captureDelay)} aria-describedby="single-capture-delay-hint"
            onChange={(event) => setCaptureDelay(event.currentTarget.valueAsNumber)} /></label>
          <small id="single-capture-delay-hint" className={validDelay(captureDelay) ? "recorder-note" : "settings-error"}>
            {validDelay(captureDelay) ? "Time to get into position. Set 0 to start immediately." : "Enter a whole number between 0 and 300 seconds."}</small>
        </div>
        <CalibrationMonitor single topic={topic} session={status?.sessionDirectory} captureProgress={<CalibrationCaptureProgress status={status} countdown={countdown} />} topicControls={<>
          <CalibrationTopicSelect value={topic} topics={config?.topics ?? []} onChange={setTopic} disabled={running} />
          {config?.topicsError && <p className="recorder-note">Topic discovery is unavailable. Configured camera topics remain available.</p>}
        </>} />
        <p className="recorder-note">The selected camera must deliver RGB8 images. Capture saves lossless PNGs at the source resolution, at least 0.5 seconds apart.</p>
        {status?.captureProgress && status.running && <p className="recorder-note" role="status">Captured {status.captureProgress.frames} / {status.captureProgress.target_frames} images.</p>}
        <button className="primary-button capture-button full calibration-start-button" disabled={running || !status || Boolean(connectionError) || !validDelay(captureDelay) || Boolean(runError)}
          aria-describedby={runError ? "single-calibration-topic-error" : undefined} title={runError || undefined}
          onClick={() => void command("run")}><Play size={18} />{showCountdown ? "Preparing capture…" : running ? "Calibration running…" : "Record and Calibrate"}</button>
        <ActionError id="single-calibration-topic-error" message={runError} subtle={demoMode} />
        {status?.running && <button className="secondary-button full" disabled={busy} onClick={() => void command("cancel")}>Cancel calibration</button>}
        {status?.sessionDirectory && <p className="recorder-note">Session: <code>{status.sessionDirectory}</code></p>}
      </section>
      <div className="single-calibration-results">
        <CalibrationHeatmaps heatmaps={status?.heatmaps} placeholder />
        <section className="surface settings-card">
          <div className="section-title"><div className="title-icon"><Check size={19} /></div><div><h2>Calibration result</h2>
            <p>Camera matrix and distortion coefficients in the existing calibration JSON format.</p></div></div>
          {status?.result && !status.running ? <>
            <p className={status.result.success ? "settings-success" : "settings-error"} role="status">
              {status.result.success ? "Single-camera calibration complete." : status.result.error}</p>
            {status.topic && <p className="recorder-note">Result topic: <code>{status.topic}</code></p>}
            {status.result.report && <ReprojectionReport report={status.result.report} />}
          </> : <p className="recorder-note">{running ? "Calibration is running…" : "Run calibration to estimate lens parameters."}</p>}
          <button className="secondary-button" disabled={!latestAvailable || running} onClick={() => void copy()}><Copy size={15} />{copied ? "Copied" : "Copy calibration"}</button>
          {latestAvailable && !status?.result?.success && <p className="recorder-note">Copy calibration uses the last successful single-camera result.</p>}
        </section>
      </div>
    </div>
    <LogPanel title="Single-camera calibration output" logs={logs} onClear={() => setLogs([])} />
  </div>;
}
