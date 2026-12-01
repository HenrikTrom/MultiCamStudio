import { demoMode } from "./api/runtime";
import { useEffect, useState } from "react";
import { Aperture, BookOpen, Camera, CircleDot, Moon, Radio, Settings, Sun } from "lucide-react";
import RecordPage from "./components/RecordPage";
import CalibrationPage from "./components/CalibrationPage";
import { getRecorderStatus } from "./api/backend";
import CameraPage from "./components/CameraPage";
import SettingsModal from "./components/SettingsModal";
import { CameraServiceProvider } from "./components/CameraService";

type Tab = "camera" | "calibration" | "record";

const tabs = [
  { id: "camera" as const, label: "Streamer", icon: Radio },
  { id: "calibration" as const, label: "Calibration", icon: Aperture },
  { id: "record" as const, label: "Record", icon: CircleDot },
];

export default function App() {
  return <CameraServiceProvider><Workspace /></CameraServiceProvider>;
}

function Workspace() {
  const [activeTab, setActiveTab] = useState<Tab>(() => {
    const tab = demoMode ? new URLSearchParams(window.location.search).get("tab") : null;
    return tab === "calibration" || tab === "record" ? tab : "camera";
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
          {demoMode && <a className="nav-item documentation-link" href="./docs/" aria-label="Documentation">
            <BookOpen size={18} strokeWidth={1.8} />
            <span>Documentation</span>
          </a>}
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
      </main>
      {settingsOpen && <SettingsModal onClose={() => setSettingsOpen(false)} />}
    </div>
  );
}
