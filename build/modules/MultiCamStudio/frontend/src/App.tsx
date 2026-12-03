import { demoMode } from "./api/runtime";
import { useEffect, useId, useState } from "react";
import { Aperture, BookOpen, Camera, CircleDot, Hand, Moon, Palette, Radio, Settings, Sun, type LucideProps } from "lucide-react";
import RecordPage from "./components/RecordPage";
import CalibrationPage from "./components/CalibrationPage";
import CalibrationPreviewPage from "./components/CalibrationPreviewPage";
import SingleCalibrationPage from "./components/SingleCalibrationPage";
import { getRecorderStatus } from "./api/backend";
import CameraPage from "./components/CameraPage";
import SettingsModal from "./components/SettingsModal";
import { CameraServiceProvider } from "./components/CameraService";

type Tab = "camera" | "calibration" | "hand-eye-calibration" | "single-camera-calibration" | "stereo-camera-calibration" | "color-calibration" | "robot-camera-calibration" | "record";

function StereoCameraIcon({ size = 18, strokeWidth = 1.8 }: Pick<LucideProps, "size" | "strokeWidth">) {
  const maskId = useId();
  return <svg width={size} height={size} viewBox="0 0 32 32" fill="none" aria-hidden="true">
    <defs><mask id={maskId}>
      <rect width={32} height={32} fill="white" />
      <Camera x={8} y={8} size={24} fill="black" stroke="black" strokeWidth={3} />
    </mask></defs>
    <g mask={`url(#${maskId})`}><Camera size={24} strokeWidth={strokeWidth} absoluteStrokeWidth /></g>
    <Camera x={8} y={8} size={24} strokeWidth={strokeWidth} absoluteStrokeWidth />
  </svg>;
}

function RobotCameraIcon({ size = 18, strokeWidth = 1.8 }: Pick<LucideProps, "size" | "strokeWidth">) {
  return <svg width={size} height={size} viewBox="0 0 40 32" fill="none" stroke="currentColor" strokeWidth={strokeWidth} aria-hidden="true">
    <Camera x={0} y={0} size={19} /><Camera x={4} y={6} size={19} />
    <path d="M25 29h14M28 29v-5l-4-7 7-9M34 10l3 5-3 3M32 9l3-4 4 2" />
    <circle cx="25" cy="17" r="3" /><circle cx="32" cy="8" r="3" />
  </svg>;
}

const tabs = [
  { id: "camera" as const, label: "Streamer", icon: Radio },
  { id: "calibration" as const, label: "Multi Camera Calibration", icon: Aperture },
  { id: "hand-eye-calibration" as const, label: "Hand-Eye Calibration", icon: Hand },
  { id: "single-camera-calibration" as const, label: "Single Camera Calibration", icon: Camera },
  { id: "stereo-camera-calibration" as const, label: "Stereo Camera Calibration", icon: StereoCameraIcon },
  { id: "robot-camera-calibration" as const, label: "Robot-Camera Calibration", icon: RobotCameraIcon },
  { id: "color-calibration" as const, label: "Color Calibration", icon: Palette },
  { id: "record" as const, label: "Record", icon: CircleDot },
];

export default function App() {
  return <CameraServiceProvider><Workspace /></CameraServiceProvider>;
}

function Workspace() {
  const [activeTab, setActiveTab] = useState<Tab>(() => {
    let tab = new URLSearchParams(window.location.search).get("tab");
    if (tab === "eye-hand-calibration") tab = "hand-eye-calibration";
    return tabs.find((entry) => entry.id === tab)?.id ?? "camera";
  });
  const [recording, setRecording] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [darkMode, setDarkMode] = useState(() => {
    try {
      return window.localStorage.getItem("multicamstudio-theme") !== "light";
    } catch {
      return true;
    }
  });

  useEffect(() => {
    document.documentElement.dataset.theme = darkMode ? "dark" : "light";
    try {
      window.localStorage.setItem("multicamstudio-theme", darkMode ? "dark" : "light");
    } catch { /* theme still works for this session */ }
  }, [darkMode]);

  useEffect(() => {
    let active = true;
    const poll = async () => {
      try { const status = await getRecorderStatus(); if (active) setRecording(status.recording); }
      catch { /* Individual pages show service errors. */ }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, []);

  return (
    <div className={darkMode ? "app-shell theme-dark" : "app-shell"}>
      <aside className="sidebar">
        <div className="brand">
          <div className="brand-mark"><Camera size={21} strokeWidth={1.8} /></div>
          <div><strong>MultiCam</strong><span>Control Studio ROS2</span><small>By Henrik Trommer</small></div>
        </div>

        <nav aria-label="Main navigation">
          <span className="nav-heading">Workspace</span>
          {tabs.map(({ id, label, icon: Icon }) => (
            <button
              className={`nav-item${activeTab === id ? " active" : ""}${id === "record" && recording ? " recording" : ""}`}
              key={id}
              aria-label={label}
              onClick={() => setActiveTab(id)}
            >
              <Icon size={18} strokeWidth={1.8} />
              <span>{label}</span>
            </button>
          ))}
          <a className="nav-item documentation-link" href="./docs/" aria-label="Documentation">
            <BookOpen size={18} strokeWidth={1.8} />
            <span>Documentation</span>
          </a>
        </nav>

        <button className="settings-button" onClick={() => setSettingsOpen(true)}><Settings size={17} /> Settings</button>
        <button
          className="settings-button theme-toggle"
          type="button"
          onClick={() => setDarkMode((enabled) => !enabled)}
          aria-label={darkMode ? "Switch to light mode" : "Switch to dark mode"}
          aria-pressed={darkMode}
          title={darkMode ? "Switch to light mode" : "Switch to dark mode"}
        >
          {darkMode ? <Sun size={17} /> : <Moon size={17} />}
          <span>{darkMode ? "Light mode" : "Dark mode"}</span>
        </button>
      </aside>

      <main className="main-content">
        {demoMode && <div className="demo-banner" role="status" aria-label="Demo mode">
          <strong>Demo mode</strong>
          <span>Prerecorded videos and saved calibration. ROS bag recording, frame capture, and calibration are disabled.</span>
          <a href="./docs/">Read the documentation</a>
        </div>}
        {activeTab === "camera" && <CameraPage />}
        {activeTab === "record" && <RecordPage recording={recording} onRecordingChange={setRecording} />}
        {activeTab === "calibration" && <CalibrationPage />}
        {activeTab === "single-camera-calibration" && <SingleCalibrationPage />}
        {(activeTab === "hand-eye-calibration" || activeTab === "stereo-camera-calibration") && <CalibrationPreviewPage key={activeTab} mode={activeTab} />}
        {["robot-camera-calibration", "color-calibration"].includes(activeTab) &&
          <div className="page"><header className="page-header"><h1>{tabs.find((tab) => tab.id === activeTab)?.label}</h1></header>
            <section className="surface settings-card"><p role="status">Under construction</p></section></div>}
      </main>
      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
