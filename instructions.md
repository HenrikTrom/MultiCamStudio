# MultiCam Control Studio ROS2: installation and everyday use

MCCS subscribes to ROS 2 Jazzy camera publishers. It provides a browser interface
for checking images, recording ROS bags and synchronized PNGs, and calibrating the camera
setup. Camera acquisition, exposure settings, triggers, and hardware clock
synchronization are managed by your publishers.

## First installation

Use a Linux host with Docker Engine and the `docker compose` command. ROS does
not have to be installed on the host. Your camera publishers must be reachable
on the configured ROS domain and publish `sensor_msgs/msg/Image` with `rgb8`
encoding. An NVIDIA GPU is optional; CPU encoding works with the default Compose
configuration. CPU previews require H.264 MediaSource support; GPU previews use
HEVC/H.265 and require HEVC MediaSource support on the browser/device.

Clone with the required calibration submodules:

```sh
git clone --recurse-submodules <repository-url>
cd MultiCamStudio
```

For an existing checkout that does not yet have the submodule files:

```sh
git submodule update --init --recursive
```

Copy `.env.example` to `.env` only on a new installation. Keep your existing `.env`
when updating. Set:

- `UID` and `GID` to the output of `id -u` and `id -g`, so recordings belong to
  your account.
- `ROS_DOMAIN_ID` and `ROS_IMAGE_TOPIC_TEMPLATE` to match your publishers.
- `ROS_CAMERA_CONTROL_SERVICE` to the camera acquisition `std_srvs/srv/SetBool`
  service (default `/camera/start_stop`).
- `MCCS_PORT` if the default GUI port 5173 is occupied.
- `MCCS_LOCALHOST=false` to allow access from other machines on your network,
  or `true` to restrict the web UI to this machine.

Edit `cfg/CameraCalibrationSettings.json` with the actual camera serial numbers,
reference camera, and board settings. Topic `{serial}` placeholders are expanded
using the IDs in `serial_numbers`; camera count changes need no native rebuild.

The checked-in `cfg` and `data` directories are mounted automatically. To use
other host directories, set `MCCS_CONFIG_DIR` and `MCCS_DATA_DIR` in `.env`; create
those directories first and place the configuration JSON in the config directory.
The calibration JSON's `savedir` is `/home/docker/workspace/data/calibration`.
Each GUI run overrides it in its settings snapshot to
`/home/docker/workspace/data/calibration/<timestamp>`, so the result JSON sits
directly alongside `settings.json`, `capture/`, `heatmaps/`, and `validation/`.
`data/calibration/latest.json` points to the latest published calibration; there
is no separate `data/logs` copy.

## Build once and start

```sh
docker compose build
docker compose up -d
```

The first build downloads and compiles the required dependencies in build stages.
Subsequent builds reuse Docker's cache. Normal startup executes installed
binaries and prebuilt GUI assets. It does not use GCC, colcon, npm, or a source
workspace, and it needs no dependency downloads.

Open **http://localhost:5173** or the Docker host's address and configured `MCCS_PORT`.
With `MCCS_LOCALHOST=false` (the default), other devices on the same network can
open `http://<host-ip>:5173`, using the configured port. Set `MCCS_LOCALHOST=true`
for localhost-only access. Apply a flag change with
`docker compose up -d --force-recreate`. The flag controls web access; ROS discovery
continues to use the ROS domain and discovery settings.
The GUI opens on the Streamer tab and the preview service starts automatically.
If publishers are not running yet, the GUI stays available and shows offline
camera topics until images arrive.

Useful commands:

```sh
docker compose ps
docker compose logs -f
docker compose down
```

Closing a browser tab leaves MCCS running. Docker's restart policy restarts the
production service after an unexpected exit or host reboot, once Docker is up.
A deliberate `docker compose down` leaves it stopped.

## Check camera images

Every tab's header reports how many configured topics are actually delivering
images. Each tile shows the topic name, resolution, measured input Hz, measured
preview Hz, and publisher count. A publisher without received images is not
counted online. Topics become offline after two seconds without an image.

Preview encoding is limited to 30 Hz; a slower publisher remains slower.
The single grey stream button in every tab shows **Start stream** while all
configured camera topics are offline, and **Stop stream** while any topic is
delivering images. It calls `ROS_CAMERA_CONTROL_SERVICE` with `data: true` or
`data: false`, respectively. Service requests, responses, and errors appear in
each tab's terminal. The button is disabled only when the camera control service
is unavailable. Its availability is discovered independently of image topics,
so stopping acquisition leaves Start enabled. While a request is pending,
additional clicks are ignored to prevent overlapping calls. A message beneath
the button identifies an unavailable service.
The status follows received images, including the two-second offline timeout,
so it also tracks camera changes made outside MCCS. The preview monitor remains
running when acquisition stops. Service discovery and response waits are bounded;
a missing or rejecting service reports an error in the terminal. Use the
focus-peaking controls, histograms, layout selector, and enlarged view to check
framing, lighting, and focus.

## Record a session

1. Open Record and choose a recordings directory inside the data mount.
2. Select topics in the checkbox menu. Configured camera topics are checked by
   default; other discovered ROS topics can also be recorded.
3. Select **Start ROS bag**. Selected messages are saved at their published rates,
   with their original payloads and header timestamps, in MCAP format.
4. Select **Stop recording** and wait for the bag metadata to finalize.

The default host output is `data/recordings/YYYY-MM-DD-HH-mm-ss/`, containing
the `.mcap` bag, `metadata.yaml`, and `session.json`. Names use local 24-hour time
(`TZ=Europe/Berlin` by default), including seconds. An existing same-second
directory is never overwritten; retry in the next second.

**Record frame** saves one lossless PNG per configured camera, independently of
the topic checkboxes, in `data/recordings/frame_YYYY-MM-DD-HH-mm-ss/`. It also
writes `frame_timestamps.jsonl` and `session.json`. Frame capture can run while
a ROS bag is recording. The button is greyed out if any configured camera topic
is offline, with an error box explaining which topics are missing. Frame capture,
calibration, and quick validation use the same button style and offline-message layout.

For synchronized PNG capture, cameras must publish valid RGB8 images of the same
resolution with nonzero, increasing timestamps from a common clock. The recorder
matches headers within `RECORD_SYNC_TOLERANCE_MS` (5 ms by default); it does not
synchronize hardware clocks. A ROS bag preserves messages as received and does
not pair, resample, or synchronize them.

## Calibrate and validate

Use the provided [ChArUco pattern](build/modules/multi-camera-calib/content/board_pattern.MCC_Patt1040x720.bmp)
at **1040 × 720 mm including its border**, with **80 mm squares**, if using the
supplied board settings. Mount it flat on a rigid backing; a flexible or bent
board degrades calibration accuracy.

1. Open Calibration and move the board through the camera views during recording.
   Record and Calibrate and Quick validation are greyed out until every configured
   camera topic is delivering images. Each button shows its own message naming
   offline topics or reporting unavailable monitoring. These conditions are also
   checked by the API, and capture is blocked if topics go offline during the countdown.
2. Set **Capture delay (seconds)** (10 seconds by default), then select Record and Calibrate.
   The red pulsing countdown appears between Capture and Calibrate while you get
   into position, and disappears when capture starts. Set the delay to 0 to start
   immediately. Your browser remembers the delay; Cancel calibration also cancels
   the countdown. Move the board through different positions and angles
   during capture (30 synchronized sets over about 15 seconds by default).
   Configure the number of sets with `calibration_capture_frames` and their spacing
   with `calibration_capture_interval_ms` in `cfg/CameraCalibrationSettings.json`.
   Defaults are 30 and 500 ms. The minimum spacing is 0.5 seconds; smaller positive
   values are raised to 500 ms. Changes apply to the next calibration run.
3. **Validate after calibration** is enabled by default. Keep the board visible
   to every camera for this final live-image check. If the rig cannot see the
   board in every camera at once, uncheck the option before starting. The browser
   remembers this choice. The solve then completes with validation marked
   **skipped**, and the latest computed calibration immediately becomes available
   in **3D view** and **Copy calibration**, including after a service restart.
4. Use Quick validation later to check the latest calibration without solving
   again. Quick validation starts immediately, without a countdown. The 3D view
   and Copy calibration controls use the latest successful pipeline result,
   including a solve completed with validation disabled.

The sidebar shows workstation **CPU** and **RAM** usage, updated every three
seconds. Hover over RAM to see used and total memory. These are host Linux usage
counters, including when MCCS runs in Docker. Unavailable readings show a dash;
the static demo does not display workstation usage.

Validation checks every camera for duplicate ArUco marker IDs. If it finds any,
the Validation preview shows only affected camera images, with repeated markers
boxed in red. Images contain no text overlays; the error message identifies the
cameras and IDs. Click the preview to
enlarge it. Cover or move extra markers outside the board, then retry Quick
validation. The diagnostic images and `duplicate_markers.json` are saved in the
attempt's `validation/` directory; this failure leaves the published calibration intact.

In the 3D view, drag with one finger on a touchscreen or with the right mouse
button to orbit around the point where the drag begins. Camera geometry supplies
the depth; empty space
uses the current orbit-depth plane. Rotation is continuous in every direction:
horizontal drags rotate around the screen's vertical axis, vertical drags around
its horizontal axis, and diagonal drags around the perpendicular screen axis.
Drag with the middle mouse button (press the wheel) to pan, and scroll the wheel
to zoom. Left-drag does not move the scene. Selecting a serial number sets the
reference frame to that camera's origin; clicking the selected serial again also
resets the frame and orbit center.

Calibration saves the original ROS RGB8 pixel values directly into lossless PNGs
at the source resolution. It does not record videos or extract frames with
FFmpeg, and it does not need a GPU or a working video encoder. The PNG capture
executable also provides Record frame and does not link FFmpeg libraries.
Images are matched using their ROS header timestamps and the configured tolerance.

Each attempt is stored under the mounted data/storage directory:

```text
data/calibration/<session>/
  capture/
    images/cam<serial>-0001.png  # same index is one synchronized camera set
    images/cam<serial>-0002.png
    frame_timestamps.jsonl
    session.json
  settings.json
  logs/
  validation/
```

The GUI checks that all expected PNGs exist before passing `capture/images`
directly to the calibration solver. `MCCS_DATA_DIR` selects the host storage root.
Failed or cancelled captures retain earlier complete sets for inspection and do
not publish a calibration result. Existing capture directories are never reused.

Capture checks that all images share one resolution. The original
`multi-camera-calib` code is used without modifications. A new calibration is
published only after live validation passes; an existing result is archived
before replacement. Every attempt retains its own images, settings, report, and
candidate under `data/calibration`. Cancellation or a failed check leaves the
published calibration intact.

### Inspect calibration recording live

The multi-camera and single-camera calibration tabs default to **Live views**.
The multi-camera monitor uses three columns; **Enlarge all camera views** opens
the full tiled grid. Single-camera live views follow the selected image topic,
including topics outside the configured rig. The compact dropdown above the
preview selects the source. **Hand-Eye Calibration** offers the same one-topic
live preview. **Stereo Camera Calibration** offers left/right topic dropdowns
with side-by-side views; the selections must be different. These tabs remember
their selections and support enlarging the views, while their calibration
workflows remain under construction. Only image topics appear in the menus.
Previews are at most 480 × 360 and
update at up to 2.5 Hz without a video encoder. Only the displayed tiles are
cropped; the recorded PNGs preserve the original image.
Configured camera topics reuse JPEG snapshots from the native streamer, so
opening calibration views adds no full-resolution ROS subscriptions. Other
selected image topics use their own subscription.

**Heatmap overlay** overlays accumulated recorded corner coverage on live images.
**Heatmaps** shows coverage alone. Detections come from the recorded PNGs and
reset for each session; the analysed-image count can trail capture. After the
countdown, a progress bar in the same position shows recorded/target images.
Both tabs use the **Record and Calibrate** action.

**Guide** displays a tab-specific GIF. Put custom animations in the mounted cfg
directory and set `MULTI_CAMERA_CALIBRATION_GUIDE_GIF` and/or
`SINGLE_CAMERA_CALIBRATION_GUIDE_GIF` in `.env` to container paths such as
`/home/docker/workspace/cfg/multi.gif`. Unset values use the bundled animation.
Recreate the service after changing these values.

### Synchronized frame diagnostics and validation retries

Record frame, calibration capture, and validation use the same native PNG
recorder and timestamp matcher. Validation retains its input set under
`validation/capture/`, including `session.json` and `frame_timestamps.jsonl`.
The recorder stops intake once its final requested set is selected, before PNG
compression, so a one-shot does not keep buffering unused full-resolution images.

`dropped_frames` counts local recorder discards, not hardware synchronization
failures or measured transport loss. `frame_discard_reasons` separates unmatched
headers, startup unmatched headers (a subset), queue overflow, and duplicate
headers. Intentional capture spacing is reported separately in
`capture_interval_skipped_frames`. Check `max_skew_ns` and saved `skew_ns` values
for actual alignment; zero means identical source timestamps for the saved set.
If `frames` is zero, `max_skew_ns=0` does not prove synchronization: no set was
saved. Failed attempts include `closest_match_skew_ns` and
`closest_candidate_timestamps_ns` when a complete candidate was observed,
`last_source_timestamps_ns`, and the selected `subscription_reliability`.

Image subscriptions automatically match reliable publishers, including those
discovered after startup, and use best effort for mixed/best-effort publishers.
`ROS_IMAGE_RELIABILITY=auto` is the default; `reliable` and `best_effort` override
it. When the recorder's bounded history fills, it reserves a future exposure
across all cameras instead of continually evicting images ahead of a delayed
camera. Header timestamps still have to fall within the configured tolerance.

Camera exposure synchronization and host delivery timing are different. For
the reported Basler interface, enable Timestamp chunks and restart its node so
`header.stamp` contains PTP-synchronized exposure timestamps. Host receipt stamps
can differ by more than 5 ms even for synchronized exposures. All cameras in a
capture must use compatible clocks; increasing tolerance cannot establish that.

If a full solve succeeds but validation acquisition fails before a calibration
is published, **Quick validation** can retry that solved candidate without
re-recording the sequence. Copy calibration, 3D view, and publishers use it only
after validation passes. This retry survives a service restart.

## Calibrate a single camera

Open **Single Camera Calibration**, choose a **Camera image topic**, set the
capture delay and **Distortion model**, and select **Record and Calibrate**. The dropdown lists configured and
discovered `sensor_msgs/msg/Image` topics, using the same discovery as Record.
Only the selected camera needs to be online. Move the same ChArUco board through
positions and angles across its image. The existing frame-count and interval
settings apply (30 frames, 500 ms by default), and the browser remembers the
topic, model, and countdown. Cancel stops the countdown or current calibration.

Images are saved as original-resolution lossless PNGs in
`data/single-camera-calibration/<timestamp>/capture/images/`. The session also
keeps the settings, image timestamps, corner coverage heatmap, intrinsic error
report, and `Calibration<width>x<height>.json`. This JSON uses the existing
`CAMERAS` format with `SerialNumber`, `ID`, `Intrinsic`, and `Distortion`, without
`Extrinsic`. Select Brown–Conrady (5 coefficients), rational polynomial (8), or
fisheye/equidistant (4). The camera's `distortion_model` identifies its coefficient
convention. The output JSON includes `reprojection_error` with RMS, mean, and
maximum pixel errors over all evaluated images, plus metrics for every image.
The **Per-image errors** table also shows images skipped for insufficient board
corners and reports evaluated/total counts; skipped images have no error value.
These are fit errors on the captured calibration images.
Configured camera topics retain their serial; other discovered image
topics receive a stable topic-based ID recorded alongside the original topic in
the session settings and capture manifest.

The tab shows capture progress, an expandable heatmap, reprojection error on the
captured observations, and console logs. **Copy calibration** uses the last
successful single-camera result, retained across restarts through
`data/single-camera-calibration/latest.json`. Failed or cancelled attempts keep
the previous result. Single-camera results are stored independently of the
multi-camera result and its ROS publishers.

## Update, restart, or move an installation

After source changes:

```sh
docker compose build
docker compose up -d
```

After `.env` or camera-ID changes:

```sh
docker compose up -d --force-recreate
```

Data and configuration live in host directories, so replacing a container or
rebuilding an image preserves them. Back up those directories as you would other
laboratory data. Stop recordings or calibration jobs before updating the service.

A built production image can also be transferred to another machine:

```sh
docker save mccs-ros2:jazzy -o mccs-ros2-jazzy.tar
# On the destination host, with Compose/config/data directories prepared:
docker load -i mccs-ros2-jazzy.tar
docker compose up -d --no-build
```

The destination needs the Compose file, its `.env`, configuration, and a writable
data directory; application sources are not mounted into the production container.
Use the same CPU architecture for a transferred image.

## Optional GPU encoding

Install a working NVIDIA driver and configure NVIDIA Container Toolkit for Docker
on the host. `nvidia-smi` must work on that host. The selected GPU must support
NVENC HEVC encoding. Docker Compose 2.30 or newer is required for `gpus: all`.

```sh
docker compose -f docker-compose.yaml -f docker-compose.gpu.yaml up -d --build --force-recreate
docker compose -f docker-compose.yaml -f docker-compose.gpu.yaml exec multicamstudio mccs-check-gpu
```

The GPU override exposes NVIDIA's video driver libraries and explicitly selects
`hevc_nvenc` for previews, replacing the base Compose `STREAMER_ENCODER` CPU
default. An existing `.env` with `STREAMER_ENCODER=libx264` does not prevent GPU
previews. ROS bag and PNG recording require no video encoder.
Plain `docker compose up -d` uses CPU mode;
the GPU filename is not loaded automatically. Use both `-f` arguments on subsequent
`up`/recreate commands, including after `.env` changes.

`mccs-check-gpu` opens NVENC and produces HEVC video from a synthetic image through
the real preview encoding path. It needs no publishers and creates no recording.
A successful `nvidia-smi` or a listing of available FFmpeg encoders alone does not
prove encoding works. The check exits nonzero on failure and does not fall back
to CPU. Inspect its FFmpeg error for missing driver libraries, unsupported drivers
or GPUs, or exhausted encoder resources.

For eight 2048x1536 cameras, stop previews first to free their encoder sessions,
then check that resolution and simultaneous channel count:

```sh
docker compose -f docker-compose.yaml -f docker-compose.gpu.yaml exec multicamstudio mccs-check-gpu 2048 1536 8
```

This holds all requested encoder sessions open together and checks each produces
video. It tests initialization and encoding, not sustained ROS/browser throughput.
The encoder selects the HEVC level for the actual dimensions; the browser receives
the matching `hvc1` profile/tier/level/constraints from the MP4 decoder configuration.
HEVC playback support depends on the browser, operating system and decoder.

To inspect the effective configuration before starting:

```sh
docker compose -f docker-compose.yaml -f docker-compose.gpu.yaml config
```

With images arriving, `/api/cameras` reports each preview's actual `encoder`.
GPU previews fail explicitly if NVENC cannot open, rather than silently falling
back to CPU. NVENC offloads compression; image reception and RGB
conversion can still use CPU.

`GPU_STREAMER_ENCODER` overrides the preview
choice in GPU mode. The normal Compose file continues to
work without NVIDIA or USB device access.

## Troubleshooting

| Symptom | Check |
| --- | --- |
| GUI unavailable | `docker compose ps` and `docker compose logs`; open the configured `MCCS_PORT`, usually 5173. |
| Bind directory missing | Create the configured `MCCS_CONFIG_DIR`/`MCCS_DATA_DIR` before starting. |
| Permission denied saving data | Match `.env` UID/GID to your account and use a data directory that account can write. |
| Topics offline | Confirm publisher domain, topic template, `rgb8` encoding, and ROS network discovery. |
| Publishers visible but images missing | Keep the default UDP transport when publishers use private container IPC. |
| Recorder cannot match frames | Check nonzero acquisition timestamps, their common clock, and synchronization tolerance. |
| Calibration cannot find the board | Keep sufficient common ChArUco corners visible in every view and match the board settings. |
| Preview unsupported by browser | GPU mode needs HEVC/H.265 MediaSource support; CPU mode needs H.264 support. The error reports the selected codec. |
| GPU previews fail with 2048x1536 images | Rebuild with the current source to use HEVC NVENC with automatic level selection. Run the probe at the actual resolution and channel count. |
| NVENC fails or previews have encoder errors | Run `mccs-check-gpu` in GPU mode; check the host driver/toolkit, video capability, GPU support, and available encoder sessions. |

To check the installed runtime artifacts without acquiring cameras:

```sh
docker compose exec multicamstudio mccs-check-runtime
```

Development and detailed technical options are described in
[the ROS 2 development guide](ros2_ws/README.md).
