import type { CalibrationStatus } from "../api/backend";

export default function CalibrationCaptureProgress({ status, countdown }: {
  status: Pick<CalibrationStatus, "running" | "captureStartsAt" | "captureProgress" | "stages"> | null;
  countdown: number | null;
}) {
  if (status?.running && status.captureStartsAt != null && countdown !== null && countdown > 0)
    return <span className="calibration-countdown" role="timer" aria-label={`Capture starts in ${countdown} seconds`}>{countdown}</span>;
  const progress = status?.captureProgress;
  if (!status?.running || !progress || !["running", "success"].includes(status.stages.capture)) return null;
  const frames = Math.min(progress.frames, progress.target_frames);
  return <div className="calibration-capture-progress">
    <progress aria-label="Recording progress" value={frames} max={progress.target_frames} />
    <small>{frames} / {progress.target_frames}</small>
  </div>;
}
