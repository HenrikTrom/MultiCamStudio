/// <reference types="vite/client" />

// The normal entry point uses fetch directly. The static demo installs a local,
// read-only implementation before mounting the same React application.
export const demoMode = import.meta.env.MODE === "demo";
export const demoReadOnlyReason = "Recording and calibration are disabled in this UI demo.";

type Runtime = {
  fetch: typeof fetch;
  assetUrl: (path: string) => string;
  attachVideo: (video: HTMLVideoElement, source: string,
    onStatus: (message: string, error?: boolean) => void) => () => void;
};
let demoRuntime: Runtime | undefined;

export function configureDemo(runtime: Runtime) {
  if (!demoMode) throw new Error("Demo services are only available in a demo build");
  demoRuntime = runtime;
}

export const apiFetch: typeof fetch = (input, init) => demoRuntime
  ? demoRuntime.fetch(input, init) : fetch(input, init);
export const assetUrl = (path: string) => demoRuntime ? demoRuntime.assetUrl(path) : path;
export function attachDemoVideo(video: HTMLVideoElement, source: string,
  onStatus: (message: string, error?: boolean) => void) {
  if (!demoRuntime) throw new Error("Demo playback is not configured");
  return demoRuntime.attachVideo(video, source, onStatus);
}
