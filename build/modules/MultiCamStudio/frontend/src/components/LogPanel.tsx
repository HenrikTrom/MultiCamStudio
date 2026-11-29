import { useEffect, useRef } from "react";
import { ChevronDown, Terminal } from "lucide-react";
import type { LogEntry } from "../api/backend";
import AnsiText from "./AnsiText";
import { useCameraService } from "./CameraService";

export default function LogPanel({ title, logs = [], onClear }: { title: string; logs?: LogEntry[]; onClear?: () => void }) {
  const outputRef = useRef<HTMLDivElement>(null);
  const camera = useCameraService();
  const combined = [...logs.map((log) => ({ ...log, key: `page-${log.id}` })),
    ...camera.logs.map((log) => ({ ...log, key: `camera-${log.id}` }))]
    .sort((left, right) => left.timestamp - right.timestamp).slice(-2000);

  useEffect(() => {
    const output = outputRef.current;
    if (output) output.scrollTop = output.scrollHeight;
  }, [logs, camera.logs]);

  return (
    <section className="log-panel">
      <header><div><Terminal size={16} /><strong>{title}</strong><span>{combined.length} events</span></div><div><button onClick={() => { onClear?.(); camera.clearLogs(); }}>Clear</button><button aria-label="Collapse log"><ChevronDown size={16} /></button></div></header>
      <div className="terminal-output" ref={outputRef}>
        {combined.length === 0 && <p className="empty-log">No output to display.</p>}
        {combined.map((log) => <p key={log.key}><time>{log.time}</time><span className={`log-level ${log.level}`}>{log.level === "success" ? "DONE" : log.level.toUpperCase()}</span><span className="log-message"><AnsiText text={log.message} /></span></p>)}
      </div>
    </section>
  );
}
