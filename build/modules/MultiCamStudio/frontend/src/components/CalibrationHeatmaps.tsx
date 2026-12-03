import { useEffect, useState } from "react";
import { Image } from "lucide-react";
import { assetUrl } from "../api/runtime";
import type { CalibrationStatus } from "../api/backend";

export default function CalibrationHeatmaps({ heatmaps, placeholder = false }: {
  heatmaps: CalibrationStatus["heatmaps"]; placeholder?: boolean;
}) {
  const [expanded, setExpanded] = useState<string | null>(null);
  const camera = heatmaps?.cameras.find((entry) => entry.serial === expanded);
  useEffect(() => {
    if (!expanded) return;
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") setExpanded(null); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [expanded]);
  if (!placeholder && !heatmaps?.cameras.length) return null;
  return <section className="surface calibration-heatmaps" aria-label="Corner coverage heatmaps">
    <div className="section-title"><div className="title-icon"><Image size={19} /></div><div>
      <h2>Corner coverage</h2><p>Brighter cells contain corners in more recorded frames. Move the board toward the image borders to fill dark areas.</p>
    </div></div>
    {heatmaps?.cameras.length ? <>
      <p className="recorder-note">Recorded session: {heatmaps.session} · Inner: central image area. Outer: the 10% border band. Click a heatmap to enlarge.</p>
      <div className="calibration-heatmap-grid">{heatmaps.cameras.map((entry) => <button key={entry.serial}
        className="calibration-heatmap expandable" aria-label={`Enlarge corner coverage for camera ${entry.serial}`}
        onClick={() => setExpanded(entry.serial)}>
        <img src={assetUrl(entry.url)} alt={`Corner coverage heatmap for camera ${entry.serial}`} />
        <strong>Camera {entry.serial}</strong>
        <span>{entry.detectedFrames}/{entry.totalFrames} frames with corners</span>
        <span>{entry.coveragePercent.toFixed(1)}% grid · {entry.borderCoveragePercent.toFixed(1)}% border</span>
      </button>)}</div>
    </> : <div className="validation-preview"><p>Record calibration images to see corner coverage.</p></div>}
    {camera && <button className="validation-preview expandable fullscreen heatmap-expanded"
      aria-label={`Close corner coverage for camera ${camera.serial}`} onClick={() => setExpanded(null)}>
      <img className="calibration-result" src={assetUrl(camera.url)} alt={`Enlarged corner coverage heatmap for camera ${camera.serial}`} />
    </button>}
  </section>;
}
