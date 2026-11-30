// All previews use one clock. Buffering freezes the group; the shortest clip
// determines the loop boundary, and late frames are corrected to the same time.
type Preview = { status: (message: string, error?: boolean) => void; failed: boolean; pending: boolean };
const previews = new Map<HTMLVideoElement, Preview>();
let running = true;
let elapsed = 0;
let startedAt: number | null = null;
let timer: ReturnType<typeof setInterval> | undefined;
let autoplayBlocked = false;

export const playbackRunning = () => running;
const time = () => elapsed + (startedAt === null ? 0 : (performance.now() - startedAt) / 1000);
function pauseClock() {
  elapsed = time();
  startedAt = null;
  previews.forEach((_, video) => video.pause());
}

function tick() {
  const active = [...previews].filter(([, preview]) => !preview.failed);
  if (!running || !active.length) { pauseClock(); return; }
  if (active.some(([video]) => video.readyState < 3)) {
    pauseClock();
    active.forEach(([, preview]) => preview.status("Loading synchronized demo videos…"));
    return;
  }
  if (autoplayBlocked) return;
  if (startedAt === null) startedAt = performance.now();
  const duration = Math.min(...active.map(([video]) => video.duration));
  let target = time();
  if (Number.isFinite(duration) && duration > 0 && target >= duration) {
    elapsed = target % duration;
    startedAt = performance.now();
    target = elapsed;
  }
  active.forEach(([video, preview]) => {
    if (!video.seeking && Math.abs(video.currentTime - target) > 0.08) video.currentTime = target;
    if (!video.paused || preview.pending) return;
    preview.pending = true;
    void video.play().then(() => {
      if (!running || autoplayBlocked) video.pause();
      else preview.status("Prerecorded demo");
    }).catch((error: unknown) => {
      if (error instanceof DOMException && error.name === "NotAllowedError") {
        autoplayBlocked = true;
        pauseClock();
        active.forEach(([, entry]) => entry.status("Click anywhere to play the demo videos"));
      }
    }).finally(() => { preview.pending = false; });
  });
}

export function setPlaybackRunning(value: boolean) {
  running = value;
  if (!value) pauseClock();
  else { autoplayBlocked = false; tick(); }
}

function resumeAfterGesture() {
  if (!autoplayBlocked) return;
  autoplayBlocked = false;
  tick();
}

export function attachVideo(video: HTMLVideoElement, source: string,
  status: (message: string, error?: boolean) => void) {
  const preview: Preview = { status, failed: false, pending: false };
  const controller = new AbortController();
  const failed = async () => {
    preview.failed = true;
    const name = source.split("/").pop();
    const code = video.error?.code;
    status(`Could not play demo video: ${name}. Checking the file…`, true);
    try {
      // A video error also covers unsupported codecs. Check the HTTP result
      // before telling the user that an existing file is missing.
      const response = await fetch(source, { method: "HEAD", cache: "no-store", signal: controller.signal });
      if (controller.signal.aborted) return;
      if (response.status === 404) {
        status(`Demo video unavailable: ${name}. Add the MP4 to demo/data.`, true);
      } else if (!response.ok) {
        status(`Could not load demo video: ${name} (HTTP ${response.status}).`, true);
      } else if (code === MediaError.MEDIA_ERR_NETWORK) {
        status(`Demo video download failed: ${name}. Check the connection and reload.`, true);
      } else {
        status(`Cannot decode demo video: ${name}. Use an H.264 MP4 with yuv420p (4:2:0) color.`, true);
      }
    } catch {
      if (!controller.signal.aborted) status(`Could not load demo video: ${name}. Check the connection and reload.`, true);
    }
  };
  video.autoplay = false;
  video.muted = true;
  video.loop = false;
  video.preload = "auto";
  video.addEventListener("error", failed);
  video.src = source;
  previews.set(video, preview);
  status("Loading synchronized demo videos…");
  if (!timer) {
    timer = setInterval(tick, 50);
    window.addEventListener("pointerdown", resumeAfterGesture);
    window.addEventListener("keydown", resumeAfterGesture);
  }
  return () => {
    controller.abort();
    previews.delete(video);
    video.removeEventListener("error", failed);
    video.pause();
    video.removeAttribute("src");
    video.load();
    if (!previews.size) {
      clearInterval(timer);
      timer = undefined;
      startedAt = null;
      elapsed = 0;
      window.removeEventListener("pointerdown", resumeAfterGesture);
      window.removeEventListener("keydown", resumeAfterGesture);
    }
  };
}
