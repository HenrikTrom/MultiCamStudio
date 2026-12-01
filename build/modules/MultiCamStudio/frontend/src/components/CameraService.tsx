import { demoMode } from "../api/runtime";
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { Play, Square } from "lucide-react";
import { getCameraStreamStatus, loadCameras, makeLog, startCameraStream, stopCameraStream,
  type Camera, type LogEntry } from "../api/backend";

function useCameraState() {
  const [cameras, setCameras] = useState<Camera[]>([]);
  const [rosDomainId, setRosDomainId] = useState<string | null>(null);
  const [streaming, setStreaming] = useState(false);
  const [connected, setConnected] = useState(false);
  const [serviceBusy, setServiceBusy] = useState(false);
  const [serviceAvailable, setServiceAvailable] = useState(false);
  const [serviceName, setServiceName] = useState("");
  const [requestedRunning, setRequestedRunning] = useState<boolean | null>(null);
  const [commandBusy, setCommandBusy] = useState(false);
  const [error, setError] = useState("");
  const [logs, setLogs] = useState<LogEntry[]>([]);
  const [generation, setGeneration] = useState(0);
  const after = useRef(0);
  const wasStreaming = useRef(false);
  const commanding = useRef(false);
  const nextLogId = useRef(1);

  useEffect(() => {
    let active = true;
    let timer: number;
    const poll = async () => {
      let controlReachable = false;
      try {
        const status = await getCameraStreamStatus(after.current);
        controlReachable = true;
        if (!active) return;
        setRosDomainId(status.rosDomainId);
        setServiceBusy(status.busy);
        setServiceAvailable(status.serviceAvailable);
        setServiceName(status.service);
        setStreaming(status.streaming);
        if (status.streaming && !wasStreaming.current) setGeneration((value) => value + 1);
        wasStreaming.current = status.streaming;
        if (status.logs.length) {
          after.current = status.logs[status.logs.length - 1].id;
          const entries = status.logs.map((line) => makeLog(nextLogId.current++, line.message,
            line.stream === "stderr" ? "warning" : "info"));
          setLogs((current) => [...current, ...entries].slice(-2000));
        }
        const discovered = await loadCameras();
        if (!active) return;
        setCameras(discovered);
        const observedRunning = demoMode ? status.streaming : discovered.some((camera) => camera.online);
        setRequestedRunning((requested) => requested === observedRunning ? null : requested);
        setConnected(true);
        setError("");
      } catch (reason) {
        if (active) {
          if (!controlReachable) setServiceAvailable(false);
          setConnected(false);
          setError(reason instanceof Error ? reason.message : "Camera monitoring unavailable");
          setCameras((current) => current.map((camera) => ({ ...camera,
            online: false, previewActive: false, inputFps: 0, streamFps: 0, publisherCount: 0 })));
        }
      } finally {
        if (active) timer = window.setTimeout(() => void poll(), 1000);
      }
    };
    void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, []);

  const change = async (running: boolean) => {
    if (commanding.current) return;
    commanding.current = true;
    setCommandBusy(true);
    try {
      setRequestedRunning(await (running ? startCameraStream() : stopCameraStream()));
    } catch (reason) {
      const message = reason instanceof Error ? reason.message : "Camera service request failed";
      setLogs((current) => [...current, makeLog(nextLogId.current++, message, "warning")].slice(-2000));
    } finally {
      commanding.current = false;
      setCommandBusy(false);
    }
  };

  const monitoringError = !connected || !streaming
    ? error ? "ROS 2 camera monitoring is unavailable. Retrying automatically…" : "Waiting for ROS 2 camera topic status."
    : cameras.length === 0 ? "No ROS 2 camera topics are configured." : "";
  const offline = cameras.filter((camera) => !camera.online);
  const captureError = monitoringError || (offline.length
    ? `Offline ROS 2 topics: ${offline.map((camera) => camera.topic || camera.name).join(", ")}. Images are required from every configured camera.` : "");
  const serviceStatus = !serviceAvailable ? `service ${serviceName || "…"} unavailable` : "";

  return { cameras, rosDomainId, streaming, connected, busy: serviceBusy || commandBusy, error, logs, generation,
    captureError, serviceStatus, serviceAvailable, requestedRunning,
    onlineCount: cameras.filter((camera) => camera.online).length,
    clearLogs: () => setLogs([]), change };
}

const CameraServiceContext = createContext<ReturnType<typeof useCameraState> | null>(null);

export function CameraServiceProvider({ children }: { children: ReactNode }) {
  const value = useCameraState();
  return <CameraServiceContext.Provider value={value}>{children}</CameraServiceContext.Provider>;
}

export function useCameraService() {
  const value = useContext(CameraServiceContext);
  if (!value) throw new Error("CameraServiceProvider is required");
  return value;
}

export function CameraControls() {
  const { cameras, rosDomainId, onlineCount, streaming, busy, error, serviceStatus, requestedRunning, change } = useCameraService();
  const running = requestedRunning ?? (demoMode ? streaming : onlineCount > 0);
  const blockedReason = demoMode ? "" : serviceStatus;
  return <div className="camera-service-controls">
    <div className="header-status" role="status">
      <span className={running ? "status-pulse" : "status-pulse offline"} />
      <div><strong>{onlineCount} / {cameras.length} topics online</strong>
        <small>ROS 2 domain ID: {rosDomainId ?? "…"}</small>
        <small>{error ? "Camera monitoring unavailable" : busy ? "Camera service request in progress…" :
          `${cameras.filter((camera) => camera.previewActive).length} previews active · 30 Hz limit`}</small></div>
    </div>
    <div className="stream-controls" aria-label="Camera stream controls" aria-busy={busy}>
      <button className="secondary-button stream-toggle" type="button" disabled={Boolean(blockedReason)}
        aria-describedby={blockedReason ? "stream-service-status" : undefined} title={blockedReason || undefined}
        onClick={() => void change(!running)}>
        {running ? <Square size={13} fill="currentColor" /> : <Play size={14} />}
        {running ? "Stop stream" : "Start stream"}
      </button>
    </div>
    {blockedReason && <small id="stream-service-status" className="stream-service-status" role="status"
      title={blockedReason}>{blockedReason}</small>}
  </div>;
}
