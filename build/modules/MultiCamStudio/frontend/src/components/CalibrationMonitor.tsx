import { useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Maximize2, X } from "lucide-react";
import { apiFetch, assetUrl, attachDemoVideo } from "../api/runtime";

type Coverage = { width: number; height: number; frames: number; detectedFrames: number;
  gridCounts: number[][]; grid_coverage_pct: number; border_coverage_pct: number };
type LiveCamera = { serial: string; topic: string; online: boolean; imageUrl?: string | null;
  videoUrl?: string; coverage?: Coverage | null; error?: string };
type LiveStatus = { cameras: LiveCamera[]; error?: string; session?: string | null };

function DemoVideo({ src }: { src: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  useEffect(() => ref.current ? attachDemoVideo(ref.current, src, () => {}) : undefined, [src]);
  return <video ref={ref} autoPlay muted loop playsInline />;
}

function CoverageOverlay({ coverage, standalone = false }: { coverage: Coverage; standalone?: boolean }) {
  const rows = coverage.gridCounts.length, columns = coverage.gridCounts[0]?.length ?? 0;
  if (!rows || !columns) return null;
  return <svg className="live-coverage-overlay" viewBox={`0 0 ${coverage.width} ${coverage.height}`} preserveAspectRatio="xMidYMid slice"
    aria-label={`Accumulated corner coverage across ${coverage.frames} recorded images`}>
    {coverage.gridCounts.flatMap((row, y) => row.map((count, x) => count > 0 ? <rect key={`${x}-${y}`}
      x={x * coverage.width / columns} y={y * coverage.height / rows}
      width={coverage.width / columns + .2} height={coverage.height / rows + .2}
      fill={`hsl(${50 * Math.min(1, count / Math.max(1, coverage.frames))} 95% 55%)`}
      fillOpacity={standalone ? 1 : .3 + .4 * count / Math.max(1, coverage.frames)} /> : null))}
  </svg>;
}

export default function CalibrationMonitor({ single = false, topic = "", topics, mode: selectedMode, session, topicControls, captureProgress, previewOnly = false }: {
  single?: boolean; topic?: string; topics?: string[]; session?: string | null; topicControls?: ReactNode; captureProgress?: ReactNode; previewOnly?: boolean;
  mode?: "calibration" | "single-camera-calibration" | "hand-eye-calibration" | "stereo-camera-calibration";
}) {
  const [live, setLive] = useState<LiveStatus | null>(null);
  const [error, setError] = useState("");
  const [overlay, setOverlay] = useState(true);
  const [heatmapOnly, setHeatmapOnly] = useState(false);
  const [guide, setGuide] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const closeRef = useRef<HTMLButtonElement>(null);
  const expandRef = useRef<HTMLButtonElement>(null);
  const mode = selectedMode ?? (single ? "single-camera-calibration" : "calibration");
  const selectedTopics = topics ?? (single ? [topic] : []);
  const query = new URLSearchParams();
  selectedTopics.filter(Boolean).forEach((value) => query.append("topic", value));
  const topicQuery = query.toString();
  const selectable = mode !== "calibration";
  const oneCamera = single || mode === "hand-eye-calibration";
  useEffect(() => {
    setLive(null); setError("");
    if (selectable && !topicQuery) return;
    let active = true;
    let timer: number;
    const controller = new AbortController();
    const poll = async () => {
      try {
        const response = await apiFetch(`/local-api/${mode}/live${topicQuery ? `?${topicQuery}` : ""}`,
          { cache: "no-store", signal: controller.signal });
        const value = await response.json();
        if (!response.ok) throw new Error(value.error || "Live calibration view unavailable");
        if (active) { setLive(value); setError(value.error || ""); }
      } catch (reason) { if (active) setError(reason instanceof Error ? reason.message : "Live calibration view unavailable"); }
      finally { if (active) timer = window.setTimeout(() => void poll(), 500); }
    };
    void poll();
    return () => { active = false; controller.abort(); window.clearTimeout(timer); };
  }, [mode, selectable, topicQuery]);
  useEffect(() => {
    if (!expanded) return;
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    closeRef.current?.focus();
    const key = (event: KeyboardEvent) => {
      if (event.key === "Escape") setExpanded(false);
      if (event.key === "Tab") {
        const dialog = closeRef.current?.closest('[role="dialog"]');
        const controls = Array.from(dialog?.querySelectorAll<HTMLElement>('button, input, select') ?? []);
        const index = controls.indexOf(document.activeElement as HTMLElement);
        event.preventDefault(); controls[(index + (event.shiftKey ? -1 : 1) + controls.length) % controls.length]?.focus();
      }
    };
    window.addEventListener("keydown", key);
    return () => { window.removeEventListener("keydown", key); document.body.style.overflow = overflow; (expandRef.current ?? previous)?.focus(); };
  }, [expanded]);
  const cameras = live?.cameras ?? [];
  const controls = <div className="calibration-monitor-controls">
    <div><button className={`secondary-button${!guide && !heatmapOnly ? " selected" : ""}`} aria-pressed={!guide && !heatmapOnly} onClick={() => { setGuide(false); setHeatmapOnly(false); }}>Live views</button>
      {!previewOnly && <button className={`secondary-button${heatmapOnly ? " selected" : ""}`} aria-pressed={heatmapOnly} onClick={() => { setHeatmapOnly(true); setGuide(false); }}>Heatmaps</button>}
      {!previewOnly && <button className={`secondary-button${guide ? " selected" : ""}`} aria-pressed={guide} onClick={() => { setGuide(true); setHeatmapOnly(false); }}>Guide</button>}</div>
    {!previewOnly && !guide && !heatmapOnly && <label><input type="checkbox" checked={overlay} onChange={(event) => setOverlay(event.target.checked)} />Heatmap overlay</label>}
    {!expanded && <button className="secondary-button" ref={expandRef} onClick={() => setExpanded(true)} aria-label="Enlarge all camera views"><Maximize2 size={15} /></button>}
  </div>;
  const content = <>
    {topicControls && <div className="calibration-topic-controls">{topicControls}</div>}
    {controls}
    {guide ? <img className="calibration-guide-gif monitor-guide" src={assetUrl(`/local-api/${mode}/guide`)} alt={single ? "Single-camera calibration board motion guide" : "Multi-camera calibration board motion guide"} /> : <>
      {error && <p className="settings-error" role="status">{error}</p>}
      <div className={`calibration-live-grid${oneCamera ? " single" : mode === "stereo-camera-calibration" ? " stereo" : ""}`} aria-label="Live calibration camera grid">
        {cameras.map((camera) => {
          const coverage = live?.session === (session ?? null) ? camera.coverage : null;
          return <div className="calibration-live-tile" key={camera.serial}>
            <div className="calibration-live-image">
              {heatmapOnly ? !coverage && <span>No recorded coverage yet</span> : camera.videoUrl ? <DemoVideo src={camera.videoUrl} /> : camera.imageUrl && camera.online
                ? <img src={assetUrl(camera.imageUrl)} alt={`Live camera ${camera.serial}`} />
                : <span>{camera.error || "Waiting for images…"}</span>}
              {(overlay || heatmapOnly) && coverage && (heatmapOnly || camera.online || camera.videoUrl) && <CoverageOverlay coverage={coverage} standalone={heatmapOnly} />}
              {!heatmapOnly && !camera.online && !camera.videoUrl && <span className="live-camera-offline">Offline</span>}
            </div>
            <strong title={camera.topic}>{camera.topic}</strong>
            {!previewOnly && <small>{coverage ? `${coverage.frames} recorded · ${coverage.grid_coverage_pct.toFixed(1)}% coverage` : "No recorded coverage yet"}</small>}
          </div>;
        })}
      </div>
      {!cameras.length && <p className="recorder-note">{selectable && !topicQuery ? "Select a camera image topic to preview it." : "Connecting live camera views…"}</p>}
      <p className="recorder-note">{previewOnly ? "Select image topics to inspect low-resolution live camera views." : "Move the board across the image and vary its angle. Heatmaps accumulate from recorded images; analysis may trail capture."}</p>
    </>}
  </>;
  return <section className="calibration-monitor" aria-label="Calibration recording monitor">
    {!expanded && content}
    {expanded && createPortal(<div className={`calibration-monitor-backdrop${document.documentElement.dataset.theme === "dark" ? " theme-dark" : ""}`} onClick={(event) => { if (event.target === event.currentTarget) setExpanded(false); }}>
      <section className="calibration-monitor-dialog surface" role="dialog" aria-modal="true" aria-label="All camera views">
        <header><div className="calibration-monitor-heading"><strong>{oneCamera ? "Single camera" : "All cameras"} · Recording monitor</strong>{captureProgress}</div><button className="secondary-button" ref={closeRef} onClick={() => setExpanded(false)} aria-label="Close all camera views"><X size={18} /></button></header>
        {content}
      </section>
    </div>, document.body)}
  </section>;
}
