import { useEffect, useState } from "react";
import { getSystemStatus, type SystemStatus } from "../api/backend";

export default function SystemUsage() {
  const [status, setStatus] = useState<SystemStatus | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    let pending = false;
    const poll = async () => {
      if (pending) return;
      pending = true;
      try {
        const value = await getSystemStatus(controller.signal);
        if (!controller.signal.aborted) setStatus(value);
      } catch { if (!controller.signal.aborted) setStatus(null); }
      finally { pending = false; }
    };
    void poll();
    const timer = window.setInterval(() => void poll(), 3000);
    return () => { controller.abort(); window.clearInterval(timer); };
  }, []);
  const cpu = status?.cpuPercent;
  const used = status?.ramUsedBytes, total = status?.ramTotalBytes;
  const ram = used != null && total != null && total > 0 ? used / total * 100 : null;
  return <div className="workstation-usage" aria-label="Workstation usage">
    <span title="Workstation CPU usage · updates every 3 seconds">CPU <strong>{cpu == null ? "—" : `${Math.round(cpu)}%`}</strong></span>
    <span title={used != null && total ? `RAM: ${(used / 2 ** 30).toFixed(1)} / ${(total / 2 ** 30).toFixed(1)} GiB · updates every 3 seconds` : "Workstation RAM usage unavailable"}>
      RAM <strong>{ram == null ? "—" : `${Math.round(ram)}%`}</strong></span>
  </div>;
}
