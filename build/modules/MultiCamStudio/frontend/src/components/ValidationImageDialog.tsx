import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, X, ZoomIn, ZoomOut } from "lucide-react";

export default function ValidationImageDialog({ views, initialIndex = 0, legend, onClose }: {
  views: Array<{ src: string; title: string }>; initialIndex?: number; legend?: ReactNode; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const pan = useRef<{ pointerId: number; x: number; y: number; left: number; top: number } | null>(null);
  const [panning, setPanning] = useState(false);
  const [dimensions, setDimensions] = useState({ width: 0, height: 0 });
  const [available, setAvailable] = useState({ width: 0, height: 0 });
  const [zoom, setZoom] = useState(1);
  const [error, setError] = useState(false);
  const [index, setIndex] = useState(initialIndex);
  const { src, title } = views[index];
  const endPan = () => {
    const active = pan.current;
    pan.current = null;
    setPanning(false);
    if (active && viewport.current?.hasPointerCapture(active.pointerId))
      viewport.current.releasePointerCapture(active.pointerId);
  };
  const navigate = (direction: -1 | 1) => {
    endPan();
    setIndex((current) => (current + direction + views.length) % views.length);
    setZoom(1); setError(false); setDimensions({ width: 0, height: 0 });
    viewport.current?.scrollTo(0, 0);
  };
  const fit = dimensions.width && available.width
    ? Math.min(1, available.width / dimensions.width, available.height / dimensions.height) : 1;
  const canPan = !error && (dimensions.width * fit * zoom > available.width + 1
    || dimensions.height * fit * zoom > available.height + 1);

  useEffect(() => {
    const element = dialog.current!;
    const previousFocus = document.activeElement;
    element.showModal();
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";
    const observer = new ResizeObserver(([entry]) => setAvailable({
      width: entry.contentRect.width, height: entry.contentRect.height,
    }));
    observer.observe(viewport.current!);
    return () => {
      observer.disconnect(); element.close(); document.body.style.overflow = previousOverflow;
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) previousFocus.focus({ preventScroll: true });
    };
  }, []);

  return <dialog ref={dialog} className="validation-image-dialog" aria-labelledby="validation-image-title"
    onKeyDown={(event) => {
      if (views.length > 1 && (event.key === "ArrowLeft" || event.key === "ArrowRight")) {
        event.preventDefault(); navigate(event.key === "ArrowLeft" ? -1 : 1);
      }
    }}
    onCancel={(event) => { event.preventDefault(); onClose(); }}>
    <header><h2 id="validation-image-title" aria-live="polite">{title}</h2>
      <div className="validation-zoom-controls">
        <button type="button" className="secondary-button" aria-label="Zoom out" disabled={zoom <= 1}
          onClick={() => setZoom((value) => Math.max(1, value / 1.5))}><ZoomOut size={18} /></button>
        <output aria-label="Image zoom">{Math.round(fit * zoom * 100)}%</output>
        <button type="button" className="secondary-button" aria-label="Zoom in" disabled={zoom >= 8}
          onClick={() => setZoom((value) => Math.min(8, value * 1.5))}><ZoomIn size={18} /></button>
        <button type="button" className="secondary-button" onClick={() => setZoom(1)}>Fit to screen</button>
        <button type="button" className="secondary-button" onClick={() => setZoom(1 / fit)}>Actual size</button>
        <button type="button" className="secondary-button" aria-label="Close validation image" autoFocus onClick={onClose}><X size={18} /></button>
      </div>
    </header>
    <div className="validation-image-stage">
      <div ref={viewport} className={`validation-image-viewport${canPan ? " can-pan" : ""}${panning ? " panning" : ""}`}
        onPointerDown={(event) => {
          if (event.pointerType !== "mouse" || event.button !== 0 || !canPan) return;
          event.preventDefault();
          const element = event.currentTarget;
          pan.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY,
            left: element.scrollLeft, top: element.scrollTop };
          element.setPointerCapture(event.pointerId);
          setPanning(true);
        }}
        onPointerMove={(event) => {
          const active = pan.current;
          if (!active || active.pointerId !== event.pointerId) return;
          if (!(event.buttons & 1)) { endPan(); return; }
          event.currentTarget.scrollLeft = active.left + active.x - event.clientX;
          event.currentTarget.scrollTop = active.top + active.y - event.clientY;
        }}
        onPointerUp={endPan} onPointerCancel={endPan} onLostPointerCapture={endPan}>
        {error ? <p role="alert">Could not load this validation image. Close the viewer and try again.</p>
          : <div className="validation-image-canvas"><img key={src} src={src} alt={title} draggable={false}
            style={{ width: dimensions.width ? Math.round(dimensions.width * fit * zoom) : undefined,
              height: dimensions.height ? Math.round(dimensions.height * fit * zoom) : undefined }}
            onLoad={(event) => setDimensions({ width: event.currentTarget.naturalWidth, height: event.currentTarget.naturalHeight })}
            onError={() => setError(true)} /></div>}
      </div>
      {views.length > 1 && <>
        <button type="button" className="validation-camera-arrow previous" aria-label="Previous camera"
          onClick={() => navigate(-1)}><ChevronLeft size={26} /></button>
        <button type="button" className="validation-camera-arrow next" aria-label="Next camera"
          onClick={() => navigate(1)}><ChevronRight size={26} /></button>
      </>}
    </div>
    <footer>{views.length > 1 && <p role="status">Camera {index + 1} of {views.length} · Use the arrows or Left/Right keys to switch views.</p>}
      {legend}<p>Zoom in, then hold the left mouse button and drag, or scroll, to inspect the corners. Press Escape to close.</p></footer>
  </dialog>;
}
