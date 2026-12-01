# UI demo

A static build of the existing React UI for GitHub Pages. No Docker, ROS 2,
Node server, or cameras are required to host it. The five previews play local
MP4s on a shared clock. The original camera tiles, histogram, focus peaking,
themes, settings display, calibration preview, and interactive 3D viewer are reused.

ROS bag recording, frame capture, calibration, and quick validation are disabled.
The demo adapter also rejects these commands if called programmatically.
Start/Stop stream controls only play/pause the prerecorded demo videos.
Displayed ROS topic status and rates are illustrative, not measurements.

## Assets

Add these files (or change their paths in `config.json`):

```
demo/data/
  1.mp4
  2.mp4
  3.mp4
  4.mp4
  5.mp4
  back_projected.jpg
  example_calibration.json
  heatmaps/
    cam<SERIAL>.svg
    summary.json
```

Use synchronized H.264 MP4s with 8-bit `yuv420p` (4:2:0) color, preferably with
identical duration, frame rate, and resolution, starting at the same instant.
Playback is muted and loops continuously at the shortest clip's duration. The
player restarts the group before waiting for end-of-clip buffering and keeps
native video looping enabled when browser timers are throttled. It waits for buffering and corrects drift;
browser playback is best-effort synchronization, not hardware frame locking.
Keep the videos short and web-sized. The build copies everything in `demo/data`
into the published site, so only put public demo assets there.

An `.mp4` extension alone does not guarantee browser playback. Encode new clips
with FFmpeg before adding them (keep input and output paths different):

```sh
ffmpeg -i input.mp4 -map 0:v:0 -an -c:v libx264 -profile:v main \
  -pix_fmt yuv420p -crf 18 -movflags +faststart demo/data/2.mp4
```

This preserves the input frame rate and duration. The bundled five clips use
H.264 Main profile, 4:2:0 color, and an MP4 index at the start for HTTP playback.

`back_projected.jpg` is an existing validation/reprojection image. Click it
to enlarge it. The calibration guide animation is reused from the application.

`example_calibration.json` is a calibration export:
`CAMERAS` must contain camera objects with `SerialNumber`, a flat 9-number
`Intrinsic` matrix, and a flat 16-number `Extrinsic` matrix. The existing viewer
also reads `main_cam_serial`, `image_width`, and `image_height`. Match the camera
serial numbers and video metadata in `config.json` to your assets.
The demo includes the five corner coverage heatmaps from recording
`2026-11-30-09-49-57`. `config.json` points to their `summary.json`, which supplies
the recorded session, camera filenames, frame counts, and coverage statistics.
The SVG images use the UI font stack (`Inter, system-ui, sans-serif`), label
Inner and Outer areas, and stay sharp when enlarged. Cells, text, and the color
legend are vector elements, with no embedded bitmap.
To update the showcase, copy a recording's complete `heatmaps/` folder to
`demo/data/heatmaps/` and rebuild.

Missing media displays a helpful message; the 3D view is enabled once a valid
calibration file is available. Rebuild/reload after changing assets or configuration.

## Run locally

From the repository root:

```sh
cd build/modules/MultiCamStudio/frontend
npm ci
npm run dev:demo
```

For a static production preview:

```sh
npm run build:demo
npm run preview:demo
```

The output is `demo/dist/`. URLs are relative so the same output works at
`https://<owner>.github.io/<repository>/` or at a domain root. Ordinary
`npm run build`, `npm run dev`, and Docker builds keep using the real backend.

In a Playwright/Chrome test environment, run the actual bundled media check from
the repository root after building:

```sh
MCCS_TEST_DIST="$PWD/demo/dist" node demo/browser-assets.test.mjs
```

It checks that every configured clip decodes, fills its histogram, and loops in
sync. It also distinguishes missing files, unsupported video, and HTTP errors.
`demo/browser.test.mjs` separately checks the full UI with generated media.

## Publish to GitHub Pages

1. Add the assets, then commit and push the changes.
2. In the repository's **Settings → Pages → Build and deployment**, select
   **GitHub Actions** as the source.
3. Run **Deploy demo and documentation to GitHub Pages** from **Actions**, selecting
   the branch containing this change. The workflow builds the demo first, builds
   Sphinx into `demo/dist/docs`, and uploads the combined `demo/dist` artifact.

The demo remains at the project root and documentation is served at `docs/`.
The demo sidebar and banner link to the documentation, and the documentation
sidebar links back. Tutorial links open the corresponding demo tab using
`?tab=camera`, `?tab=calibration`, or `?tab=record`.
See [documentation maintenance](../docs/README.md) for local builds and image names.

Publication is manual so assets can be added before the first deployment.
See the [GitHub Pages configuration guide](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).
