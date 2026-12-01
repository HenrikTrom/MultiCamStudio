import { apiFetch, demoMode } from "../api/runtime";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Columns2, Columns3, Focus as FocusIcon, Grid2X2, Maximize2, Minimize2, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import type { Camera } from "../api/backend";
import { CameraControls, useCameraService } from "./CameraService";
import CameraStream, { emptyHistogram, type FocusPeakingSettings, type HistogramData } from "./CameraStream";
import LogPanel from "./LogPanel";

function Histogram({ data, active }: { data: HistogramData; active: boolean }) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    const context = canvas?.getContext("2d");
    if (!canvas || !context) return;
    context.clearRect(0, 0, canvas.width, canvas.height);
    context.fillStyle = "#111814";
    context.fillRect(0, 0, canvas.width, canvas.height);
    // Buffered video and late samples must never redraw a histogram for an
    // offline camera, even if they still contain the final image's pixels.
    if (!active) return;
    context.save();
    context.globalAlpha = 0.5;
    const draw = (values: number[], color: string) => {
      const binWidth = canvas.width / values.length;
      context.fillStyle = color;
      values.forEach((value, index) => {
        const height = value * (canvas.height - 6);
        context.fillRect(index * binWidth, canvas.height - 3 - height, binWidth, height);
      });
    };
    draw(data.luminance, "#e5ebe7");
    draw(data.red, "#ef6660");
    draw(data.green, "#5fc681");
    draw(data.blue, "#6295e7");
    context.restore();
  }, [data, active]);
  return <canvas ref={canvasRef} width={512} height={72} aria-label="256-bin RGB and luminance histogram" />;
}

function CameraTile({ camera, focus, streaming, expanded, onExpand }: {
  camera: Camera; focus: FocusPeakingSettings; streaming: boolean; expanded: boolean; onExpand: (value: boolean) => void;
}) {
  const enabled = streaming && camera.online && camera.ready && !camera.error && !camera.imageError;
  const framePointer = useRef<{
    id: number;
    x: number;
    y: number;
    panX: number;
    panY: number;
  } | null>(null);
  const dragged = useRef(false);
  const [failed, setFailed] = useState(false);
  const [status, setStatus] = useState("Connecting…");
  const [pan, setPan] = useState({ x: .5, y: .5 });
  const [zoom, setZoom] = useState(1);
  const fitScale = Math.min(1920 / (camera.width || 1920), 1080 / (camera.height || 1080));
  const detailScale = Math.min(1, fitScale);
  const detailWidth = Math.max(2, Math.floor(camera.width * fitScale / 2) * 2);
  const detailHeight = Math.max(2, Math.floor(camera.height * fitScale / 2) * 2);
  const nativeZoom = 1 / detailScale;
  const session = useRef("");
  const roi = useRef({ ...pan, zoom });
  const cropFractionX = Math.max(detailScale, 1 / zoom);
  const cropFractionY = cropFractionX;
  roi.current = { x: Math.max(cropFractionX / 2, Math.min(1 - cropFractionX / 2, pan.x)),
    y: Math.max(cropFractionY / 2, Math.min(1 - cropFractionY / 2, pan.y)), zoom };
  const [detailSource, setDetailSource] = useState("");
  const frameRef = useRef<HTMLDivElement>(null);
  const [visible, setVisible] = useState(true);
  useEffect(() => {
    if (!frameRef.current || !window.IntersectionObserver) return;
    const observer = new IntersectionObserver(([entry]) => setVisible(entry.isIntersecting));
    observer.observe(frameRef.current);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!expanded || demoMode || !enabled) return;
    const controller = new AbortController();
    let last = "", pending = false;
    const update = async () => {
      const query = new URLSearchParams({ session: session.current, x: String(roi.current.x),
        y: String(roi.current.y), zoom: String(roi.current.zoom) }).toString();
      if (query === last || pending) return;
      pending = true;
      try {
        const response = await apiFetch(`${camera.source.replace(/\/stream$/, "/roi")}?${query}`,
          { method: "POST", signal: controller.signal });
        if (response.ok) last = query;
      } catch { /* Reconnect and the next control update can retry. */ }
      finally { pending = false; }
    };
    const timer = window.setInterval(() => void update(), 100);
    void update();
    return () => { controller.abort(); window.clearInterval(timer); };
  }, [expanded, camera.source, enabled]);
  const previewCamera = { ...camera, source: expanded && !demoMode ? detailSource : camera.source };
  const previewEnabled = enabled && (visible || expanded);
  const [histogram, setHistogram] = useState<HistogramData>(emptyHistogram);
  const handleStatus = useCallback((message: string, error = false) => {
    setStatus(message);
    setFailed(error);
  }, []);
  const handleHistogram = useCallback((value: HistogramData) => setHistogram(value), []);

  useEffect(() => {
    if (!expanded) return;
    const close = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        onExpand(false);
      }
    };
    window.addEventListener("keydown", close);
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    return () => { window.removeEventListener("keydown", close); document.body.style.overflow = previousOverflow; };
  }, [expanded, onExpand]);

  const toggleExpanded = (x = .5, y = .5) => {
    if (!expanded) {
      session.current = `roi-${Date.now()}-${Math.random().toString(36).slice(2)}`;
      setPan({ x, y }); setZoom(nativeZoom);
      setDetailSource(`${camera.source}?${new URLSearchParams({ view: "detail", session: session.current,
        x: String(x), y: String(y), zoom: String(nativeZoom) })}`);
    }
    onExpand(!expanded);
  };

  const problem = camera.error || camera.imageError;
  const visibleStatus = !streaming ? "Preview stopped" : problem || (!camera.online ?
    camera.publisherCount ? "Waiting for images" : "Topic offline" : !camera.ready ? "Preparing preview…" : status);
  const live = previewEnabled && (expanded && !demoMode ? status === "Live" : camera.previewActive) && !failed;
  const hz = (value: number) => `${value.toFixed(1)} Hz`;

  return (
    <article className="camera-tile" data-camera-id={camera.id}>
      <div
        ref={frameRef}
        data-preview-demo={demoMode || undefined}
        className={expanded ? "camera-frame expanded" : "camera-frame"}
        role="button"
        tabIndex={0}
        aria-label={expanded ? `Drag to pan ${camera.name}; click or press Escape to close` : `Enlarge ${camera.name}`}
        style={{ ...(!expanded && camera.width && camera.height ? { aspectRatio: `${camera.width} / ${camera.height}` } : {}),
          ...(demoMode && expanded ? { "--pan-x": `${(.5 - roi.current.x) * camera.width}px`, "--pan-y": `${(.5 - roi.current.y) * camera.height}px`, "--detail-zoom": zoom } : {}) } as React.CSSProperties}
        onClick={(event) => {
          if (dragged.current) {
            dragged.current = false;
            return;
          }
          const bounds = event.currentTarget.getBoundingClientRect();
          const scale = Math.min(bounds.width / (camera.width || 1), bounds.height / (camera.height || 1));
          const width = camera.width * scale, height = camera.height * scale;
          toggleExpanded(Math.max(0, Math.min(1, (event.clientX - bounds.left - (bounds.width - width) / 2) / (width || 1))),
            Math.max(0, Math.min(1, (event.clientY - bounds.top - (bounds.height - height) / 2) / (height || 1))));
        }}
        onPointerDown={(event) => {
          if (!expanded || event.button !== 0) return;
          dragged.current = false;
          framePointer.current = {
            id: event.pointerId,
            x: event.clientX,
            y: event.clientY,
            panX: roi.current.x,
            panY: roi.current.y,
          };
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          const pointer = framePointer.current;
          if (!pointer || pointer.id !== event.pointerId) return;
          const deltaX = event.clientX - pointer.x;
          const deltaY = event.clientY - pointer.y;
          if (Math.abs(deltaX) + Math.abs(deltaY) > 2) dragged.current = true;
          const bounds = event.currentTarget.getBoundingClientRect();
          const outWidth = detailWidth, outHeight = detailHeight;
          // Account for letterboxing inside the fixed Full-HD encoded canvas.
          const scale = demoMode ? Math.min(bounds.width / outWidth, bounds.height / outHeight)
            : Math.min(bounds.width / 1920, bounds.height / 1080);
          const displayWidth = outWidth * scale;
          const displayHeight = outHeight * scale;
          setPan({
            x: Math.max(0, Math.min(1, pointer.panX - deltaX / (displayWidth || 1) * cropFractionX)),
            y: Math.max(0, Math.min(1, pointer.panY - deltaY / (displayHeight || 1) * cropFractionY)),
          });
        }}
        onPointerUp={(event) => {
          if (framePointer.current?.id === event.pointerId) framePointer.current = null;
        }}
        onPointerCancel={() => { framePointer.current = null; }}
        onWheel={(event) => { if (expanded) setZoom((value) => Math.max(1, Math.min(nativeZoom, value * Math.exp(-event.deltaY * .002)))); }}
        onKeyDown={(event) => {
          if (event.target !== event.currentTarget) return;
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            toggleExpanded();
          }
        }}
      >
        <CameraStream enabled={previewEnabled} camera={previewCamera} previewMode={expanded ? "detail" : "overview"}
          focus={focus} onStatus={handleStatus} onHistogram={handleHistogram} />
        {(!previewEnabled || failed) && (
          <div className="signal-fallback">
            <RefreshCw size={25} />
            <span>{visibleStatus}</span>
            <small>{camera.topic}</small>
          </div>
        )}
        <div className={live ? "stream-badge" : "stream-badge offline"}><span />{live ? demoMode ? "DEMO" : "LIVE" : camera.online && streaming ? "ONLINE" : "OFFLINE"}</div>
        {expanded && <div className="detail-controls" role="toolbar" aria-label="Detail view controls"
          onClick={(event) => event.stopPropagation()} onPointerDown={(event) => event.stopPropagation()}>
          <span>{demoMode ? "Demo preview" : "Detail"} · {Math.round(zoom / nativeZoom * 100)}%</span>
          <button onClick={() => { setZoom(1); setPan({ x: .5, y: .5 }); }}>Fit</button>
          <button onClick={() => setZoom(nativeZoom)}>1:1</button>
          <input aria-label="Detail zoom" type="range" min="1" max={nativeZoom} step="0.01" value={zoom}
            disabled={nativeZoom <= 1} onChange={(event) => setZoom(Number(event.target.value))} />
          <button aria-label="Close detail view" onClick={() => onExpand(false)}><X size={15} /></button>
        </div>}
        <span className="icon-overlay" aria-hidden="true">{expanded ? <Minimize2 size={16} /> : <Maximize2 size={16} />}</span>
      </div>
      <div className="camera-histogram"><div><strong>Histogram</strong><span className="histogram-legend"><i className="luma" />Y<i className="red" />R<i className="green" />G<i className="blue" />B</span></div><Histogram data={histogram} active={live} /></div>
      <footer>
        <div><strong>{camera.name}</strong><span>{camera.id} · {visibleStatus}</span></div>
        <div className="camera-meta"><span>{camera.resolution}</span></div>
      </footer>
      <div className="topic-details">
        <code title={camera.topic}>{camera.topic}</code>
        <div><span>Input <strong>{hz(camera.inputFps)}</strong></span>
          <span>Preview <strong>{hz(camera.streamFps)}</strong></span>
          <span>{camera.publisherCount} publisher{camera.publisherCount === 1 ? "" : "s"}</span></div>
      </div>
    </article>
  );
}

export default function CameraPage() {
  const [columns, setColumns] = useState(3);
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [pageVisible, setPageVisible] = useState(() => !document.hidden);
  useEffect(() => {
    const update = () => setPageVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  const { cameras: streamCameras, streaming, generation: streamGeneration } = useCameraService();
  const [focus, setFocus] = useState<FocusPeakingSettings>({
    enabled: true,
    threshold: 0.35,
    softness: 0.01,
    opacity: 0.85,
    radius: 1,
    maxFps: 30,
    color: "#ff1818",
  });
  const options = useMemo(() => [
    { value: 1, icon: Columns2, label: "1 column" },
    { value: 2, icon: Grid2X2, label: "2 columns" },
    { value: 3, icon: Columns3, label: "3 columns" },
  ], []);

  return (
    <div className="page">
      <header className="page-header">
        <div><p className="eyebrow">Live workspace</p><h1>Streamer</h1><p>Monitor ROS camera images and measured stream frequencies.</p></div>
        <CameraControls />
      </header>

      <section className="toolbar surface">
        <div className="toolbar-group"><SlidersHorizontal size={17} /><span>Grid layout</span>
          <div className="segmented">
            {options.map(({ value, icon: Icon, label }) => (
              <button className={columns === value ? "selected" : ""} onClick={() => setColumns(value)} key={value} aria-label={label} title={label}>
                <Icon size={16} /> <span>{value}</span>
              </button>
            ))}
          </div>
        </div>
      </section>

      <section className="focus-toolbar surface" aria-label="Focus peaking controls">
        <div className="focus-heading"><FocusIcon size={17} /><strong>Focus peaking</strong><label className="focus-toggle"><input type="checkbox" checked={focus.enabled} onChange={(event) => setFocus((value) => ({ ...value, enabled: event.target.checked }))} /><span>{focus.enabled ? "On" : "Off"}</span></label></div>
        <label>Threshold<input type="range" min="0.02" max="0.40" step="0.01" value={focus.threshold} onChange={(event) => setFocus((value) => ({ ...value, threshold: Number(event.target.value) }))} /><output>{focus.threshold.toFixed(2)}</output></label>
        <label>Softness<input type="range" min="0.01" max="0.20" step="0.01" value={focus.softness} onChange={(event) => setFocus((value) => ({ ...value, softness: Number(event.target.value) }))} /><output>{focus.softness.toFixed(2)}</output></label>
        <label>Opacity<input type="range" min="0.10" max="1" step="0.05" value={focus.opacity} onChange={(event) => setFocus((value) => ({ ...value, opacity: Number(event.target.value) }))} /><output>{focus.opacity.toFixed(2)}</output></label>
        <label>Radius<input type="range" min="1" max="4" step="0.5" value={focus.radius} onChange={(event) => setFocus((value) => ({ ...value, radius: Number(event.target.value) }))} /><output>{focus.radius.toFixed(1)}</output></label>
        <label>Max FPS<input type="range" min="5" max="60" step="5" value={focus.maxFps} onChange={(event) => setFocus((value) => ({ ...value, maxFps: Number(event.target.value) }))} /><output>{focus.maxFps}</output></label>
        <label className="focus-color">Color<input type="color" value={focus.color} onChange={(event) => setFocus((value) => ({ ...value, color: event.target.value }))} /></label>
      </section>

      {(demoMode || !streaming) && <p className="stream-explanation">{demoMode ? "Five synchronized prerecorded camera views. Topic status and frequencies are illustrative." : "Preview monitoring is unavailable. Retrying automatically…"}</p>}
      <section className="camera-grid" style={{ "--columns": columns } as React.CSSProperties}>
        {streamCameras.map((camera) => <CameraTile camera={camera} focus={focus} streaming={streaming && pageVisible && (!expandedId || expandedId === camera.id)}
          expanded={expandedId === camera.id} onExpand={(value) => setExpandedId(value ? camera.id : null)} key={`${camera.id}-${streamGeneration}`} />)}
      </section>
      {streamCameras.length === 0 && <section className="surface pending-feature"><p>{streaming ? "Loading configured topics…" : "Waiting for preview monitoring to load your configured camera topics…"}</p></section>}
      <LogPanel title="Camera service" />
    </div>
  );
}
