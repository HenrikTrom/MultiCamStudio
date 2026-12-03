import { useEffect, useState } from "react";
import { getRecorderConfig } from "../api/backend";
import { CameraControls } from "./CameraService";
import CalibrationMonitor from "./CalibrationMonitor";
import CalibrationTopicSelect from "./CalibrationTopicSelect";

type Mode = "hand-eye-calibration" | "stereo-camera-calibration";

function savedTopics(mode: Mode): string[] {
  try {
    const value: unknown = JSON.parse(window.localStorage.getItem(`multicamstudio-${mode}-topics`) ?? "null");
    if (Array.isArray(value) && value.every((topic) => typeof topic === "string")) return value.slice(0, mode === "stereo-camera-calibration" ? 2 : 1);
  } catch { /* Use discovered topics if storage is unavailable. */ }
  return [];
}

export default function CalibrationPreviewPage({ mode }: { mode: Mode }) {
  const stereo = mode === "stereo-camera-calibration";
  const title = stereo ? "Stereo Camera Calibration" : "Hand-Eye Calibration";
  const [selected, setSelected] = useState<string[]>(() => savedTopics(mode));
  const [config, setConfig] = useState<Awaited<ReturnType<typeof getRecorderConfig>> | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let active = true;
    let timer: number;
    const poll = async () => {
      try {
        const value = await getRecorderConfig();
        if (!active) return;
        setConfig(value); setError("");
        const images = value.topics.filter((topic) => topic.types.includes("sensor_msgs/msg/Image"));
        setSelected((current) => {
          const first = current[0] ?? images[0]?.name ?? "";
          return stereo ? [first, current[1] ?? images.find((topic) => topic.name !== first)?.name ?? ""] : [first];
        });
      } catch (reason) { if (active) setError(reason instanceof Error ? reason.message : "Topic discovery unavailable"); }
      finally { if (active) timer = window.setTimeout(() => void poll(), 5000); }
    };
    void poll();
    return () => { active = false; window.clearTimeout(timer); };
  }, [stereo]);
  useEffect(() => {
    if (!selected.length) return;
    try { window.localStorage.setItem(`multicamstudio-${mode}-topics`, JSON.stringify(selected)); }
    catch { /* Topic selection still works for this visit. */ }
  }, [selected, mode]);
  return <div className="page">
    <header className="page-header"><div><p className="eyebrow">Camera alignment</p><h1>{title}</h1>
      <p>{stereo ? "Select left and right ROS 2 image topics to inspect both cameras." : "Select a ROS 2 image topic to inspect the camera view."}</p>
    </div><CameraControls /></header>
    <section className="surface settings-card calibration-preview-card">
      {error && <p className="settings-error" role="alert">{error}</p>}
      {config?.topicsError && <p className="recorder-note">Topic discovery is unavailable. Configured camera topics remain available.</p>}
      <CalibrationMonitor mode={mode} topics={selected} previewOnly topicControls={<>
        <CalibrationTopicSelect label={stereo ? "Left camera image topic" : "Camera image topic"} value={selected[0] ?? ""}
          topics={config?.topics ?? []} exclude={stereo ? selected[1] : ""} onChange={(topic) => setSelected((current) => [topic, ...current.slice(1)])} />
        {stereo && <CalibrationTopicSelect label="Right camera image topic" value={selected[1] ?? ""}
          topics={config?.topics ?? []} exclude={selected[0]} onChange={(topic) => setSelected((current) => [current[0] ?? "", topic])} />}
      </>} />
    </section>
    <section className="surface settings-card calibration-construction"><p role="status">Under construction</p>
      <p className="recorder-note">Live camera previews are available. The calibration workflow is under construction.</p></section>
  </div>;
}
