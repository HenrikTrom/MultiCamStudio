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
  camera-1.mp4
  camera-2.mp4
  camera-3.mp4
  camera-4.mp4
  camera-5.mp4
  calibration-board.png
  example_calibration.json
```

Use synchronized H.264 MP4s, preferably with identical duration, frame rate,
and resolution, starting at the same instant. Playback is muted and loops at
the shortest clip's duration. The player waits for buffering and corrects drift;
browser playback is best-effort synchronization, not hardware frame locking.
Keep the videos short and web-sized. The build copies everything in `demo/data`
into the published site, so only put public demo assets there.

`calibration-board.png` is an existing validation/reprojection image. Click it
to enlarge it. The calibration guide animation is reused from the application.

`example_calibration.json` is a calibration export:
`CAMERAS` must contain camera objects with `SerialNumber`, a flat 9-number
`Intrinsic` matrix, and a flat 16-number `Extrinsic` matrix. The existing viewer
also reads `main_cam_serial`, `image_width`, and `image_height`. Match the camera
serial numbers and video metadata in `config.json` to your assets.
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

## Publish to GitHub Pages

1. Add the assets, then commit and push the changes.
2. In the repository's **Settings → Pages → Build and deployment**, select
   **GitHub Actions** as the source.
3. Run **Deploy UI demo to GitHub Pages** from **Actions**, selecting the branch
   containing this change. The workflow builds and uploads only `demo/dist`.

Publication is manual so assets can be added before the first deployment.
See the [GitHub Pages configuration guide](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).
