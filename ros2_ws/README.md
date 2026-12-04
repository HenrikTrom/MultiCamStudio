# MultiCamStudio ROS 2 setup

The default container launches the MCCS web GUI and the ROS 2 Jazzy image preview
service together. The Streamer tab shows live images and topic statistics. The Record tab saves
ROS bags and synchronized PNGs, and Calibration provides capture, solving, and live ROS
validation. `multi-camera-calib` is unchanged.

## Build and launch

From the repository root on the Linux ROS host:

```sh
docker compose build
docker compose up -d
```

Open **http://localhost:5173** (or the Docker host's address). `MCCS_PORT` in `.env`
controls the GUI port. The internal `STREAMER_PORT` defaults to 8080 and must be
different from `MCCS_PORT`; browsers use the GUI port for both the app and streams.
`MCCS_LOCALHOST=false` (the default) binds the GUI to all IPv4 interfaces, allowing
other devices on the network to open `http://<host-ip>:5173`. Set it to `true` to
bind only to `127.0.0.1`. This applies to both production and development; the
development API and internal preview server use loopback behind the GUI proxy.
ROS discovery is configured separately.
The preview service starts automatically and stays running while camera acquisition
is stopped. Unexpected preview-process exits trigger automatic restart.

After code changes, use `docker compose up -d --build`. After configuration
changes, use `docker compose up -d --force-recreate`. Check the service with
`docker compose ps` and `docker compose logs -f`; stop with `docker compose down`.

The runtime image contains the compiled C++ executable, prebuilt React assets,
a Node server using only built-in modules, and the prebuilt calibration tool. Startup installs no dependencies
and performs no compilation. The final runtime stage starts the GUI even when
camera publishers are absent or the preview process fails to initialize.

## Camera connection settings

Camera publishers run separately. MCCS subscribes and can start/stop acquisition
through their `std_srvs/srv/SetBool` service; camera configuration and hardware
triggers stay with the publishers. Camera IDs and order come from
`cfg/CameraCalibrationSettings.json` → `serial_numbers`. ROS connections are set
in `.env`:

```dotenv
MCCS_PORT=5173
MCCS_LOCALHOST=false
ROS_DOMAIN_ID=97
RMW_IMPLEMENTATION=rmw_fastrtps_cpp
ROS_AUTOMATIC_DISCOVERY_RANGE=SUBNET
FASTDDS_BUILTIN_TRANSPORTS=UDPv4
ROS_IMAGE_TOPIC_TEMPLATE=/grasshopper/camera_{serial}/image_raw
ROS_CAMERA_CONTROL_SERVICE=/camera/start_stop
STREAMER_PORT=8080
STREAMER_BITRATE_MBIT=4
STREAMER_ENCODER=libx264
```

The topic template must contain exactly one `{serial}` placeholder. For serial
`19037266`, this template subscribes to
`/grasshopper/camera_19037266/image_raw`. Another valid template is
`/images/camera_{serial}`. A ROS path component cannot start with a numeric serial.

The configuration is mounted read-only. The GUI's Settings dialog shows the
current domain, topic template, preview limit, and IDs. Edit `.env` or the JSON
file on the host and recreate the container to apply changes. Legacy direct
camera and eye-tracker settings are not used.

Compose uses host networking and host IPC. Fast DDS defaults to UDP so publishers
with private container IPC can deliver images. When all participants share host
IPC and compatible user permissions, `FASTDDS_BUILTIN_TRANSPORTS=DEFAULT` enables
shared memory. See the [Fast DDS Docker requirements](https://fast-dds.docs.eprosima.com/en/v2.14.7/docker/shm_docker.html).
The ROS domain must match the publishers. `rmw_cyclonedds_cpp` is also installed.

**Docker troubleshooting:** If camera images do not reach MCCS, the camera-streaming
container may also need host IPC. Add `ipc: host` to the camera publisher's Compose
service (or `--ipc=host` to `docker run`), then recreate that container. MCCS's
supplied Compose file already enables host IPC.

Every tab exposes the same topics-online dashboard and Start/Stop buttons.
`POST /local-api/camera-stream/start` calls `ROS_CAMERA_CONTROL_SERVICE` with
`data: true`; `/stop` uses `data: false`. These routes control acquisition,
while preview-process management remains internal to the server. The client waits
up to 10 seconds for discovery and another 10 seconds for the response, reports
`success` and `message`, and fails on rejection or timeout. Concurrent calls are
rejected with HTTP 409. `/local-api/camera-stream/status` includes preview health
(`streaming`), service name (`service`), ROS service availability (`serviceAvailable`), request state (`busy`), and incremental
stdout/stderr logs. All tab terminals include those logs. Buttons use actual
image liveness for the Start/Stop label. A separate ROS SetBool discovery watcher
controls button availability, so zero online cameras still allows Start when
the service is present. Pending requests ignore repeated clicks.

## Streamer tab and statistics

Each configured camera has a tile showing its ROS topic, resolution, publisher
count, measured **Input Hz**, and measured **Preview Hz**. The header counts topics
actually delivering images, rather than configured IDs or advertised publishers.

Rates use a sliding two-second window and the steady clock. A topic becomes
offline after three seconds without an image by default; its displayed rates become zero.
Set `STREAMER_TIMEOUT_SEC=3` in `.env` to change this image-inactivity threshold
(0.1–3600 seconds). Compose passes it to the preview service, which exposes the
effective timeout to the GUI so histogram expiry uses the same value. This also
sets the media-timeline gap threshold used when cameras resume.
An advertised publisher without received images is not counted online. Invalid
images still count as topic traffic, but show an image-format error and cannot
produce a preview. A missing topic appears automatically when images arrive;
preview connections retry after failures. The configured preview frequency is a
ceiling, not an assumed source frequency. Preview Hz measures encoded output, rather than
browser rendering performance.

The existing focus-peaking controls, histograms, grid layouts, enlargement, and
light/dark themes remain available. Frozen/offline images are covered with their
connection status instead of being labeled LIVE.
Histograms read an aspect-preserving canvas sample bounded to 160 × 120 pixels
at 10 Hz, below the Full-HD limit; they never read the original-resolution image.

## Image and transport contract

- Input: `sensor_msgs/msg/Image`, **`encoding: rgb8`**, with positive even dimensions
  for YUV420 video. Padded rows are supported through `Image.step`.
- Volatile, depth-one preview subscriptions automatically request reliable
  delivery when all publishers offer it, including publishers discovered after
  startup. Mixed/best-effort offers use best effort. Set
  `ROS_IMAGE_RELIABILITY=auto|reliable|best_effort` to choose the policy.
  Other encodings and malformed buffers are rejected.
- Each camera retains one latest input and one latest encoded fragment, with a
  30 Hz encoding ceiling. Slower publishers are not duplicated or accelerated.
- Dimensions are learned from the first valid image. Restart the preview service
  after a resolution change. Recording and calibration validate one shared resolution across all cameras.
- Browser transport is H.264 High (`libx264`/`h264_nvenc`) or HEVC Main (`hevc_nvenc`) in
  fragmented MP4 with the reference streamer's 13-byte record framing. Fixed codec
  levels cover all bounded Full-HD outputs. HEVC uses an `hvc1` sample entry;
  the browser codec string includes the profile/tier/level/constraints from `hvcC`.
  H.264 uses `avc1` with profile/level from the SPS. The browser/device must support
  MediaSource playback of the selected codec; HEVC availability varies by platform.
- The default `STREAMER_ENCODER=libx264` uses CPU encoding and skips GPU probes.
  `STREAMER_ENCODER=auto` is also available to try NVENC with CPU fallback.

For NVIDIA acceleration with NVIDIA Container Toolkit installed:

```sh
docker compose -f docker-compose.yaml -f docker-compose.gpu.yaml up -d --build --force-recreate
docker compose -f docker-compose.yaml -f docker-compose.gpu.yaml exec multicamstudio mccs-check-gpu
```

The GPU override exposes the video driver and selects `auto` (H.264 NVENC with CPU fallback) for
previews, overriding the base configuration's CPU preview default.
It requires Docker Compose >= 2.30, a working host NVIDIA driver, NVIDIA Container
Toolkit, and a GPU supporting NVENC H.264. Always keep both Compose files when
recreating the service. Use `GPU_STREAMER_ENCODER` to override the preview choice
in GPU mode. ROS bag and PNG recording require no video encoder.
CPU throughput depends on camera count and resolution.

`mccs-check-gpu` encodes synthetic 1280x720 RGB through the preview's real H.264/fMP4
path without initializing ROS discovery or accessing cameras. The native command
is `camera_tab_ros2_web_streamer --check-encoder [h264_nvenc|hevc_nvenc|libx264|auto] [width height channels]`, with
`hevc_nvenc` as the native command default; `mccs-check-gpu` explicitly tests H.264.
Explicit NVENC selection never falls back to CPU;
only `auto` permits fallback. No FFmpeg CLI or compiler is needed in production.
After stopping active previews, use `mccs-check-gpu 2048 1536 8` to test eight
simultaneous sessions with that source resolution and bounded preview outputs. The check reports the actual encoder
and browser codec for each channel. It does not benchmark sustained frame rate.
The regression script `test/test_encoder.py` checks 2048x1536 with CPU encoding;
use `--encoder h264_nvenc --channels 8` in a GPU-enabled test container to check
concurrent NVENC sessions. `STREAMER_EXECUTABLE` can select a freshly built binary.

## Recording

The Record tab provides a checkbox menu of discovered ROS topics. Configured
camera topics are selected by default, including cameras not currently online.
Choose a directory inside the mounted data folder and select **Start ROS bag**.
The `record_rosbag.py` supervisor runs native `ros2 bag record` with the selected
topics and MCAP storage. Image payloads and header timestamps are preserved at
published rates; messages are not matched, resized, or video encoded.

Default output is `data/recordings/YYYY-MM-DD-HH-mm-ss/`, containing an `.mcap`
file, rosbag2 `metadata.yaml`, and a completion `session.json` with topic names,
message count, and start/finish times. The name uses local 24-hour time; `TZ`
defaults to `Europe/Berlin`. Seconds prevent minute-level collisions. An existing
same-second directory is rejected, never overwritten. Stop recording before
shutting down the host. Stop and Docker shutdown signal the native recorder to
flush data and finalize metadata; an interrupted or failed bag is reported as an
error.

**Record frame** runs the PNG recorder in one-set mode. It saves every configured
camera, independently of the topic checkboxes, in
`data/recordings/frame_YYYY-MM-DD-HH-mm-ss/`:

- `cam<serial>.png`: original RGB8 pixel values as lossless PNGs.
- `frame_timestamps.jsonl`: batch timestamp, each camera's original timestamp in
  nanoseconds, and the maximum spread. Preserve 64-bit integer precision.
- `session.json`: resolution, source cameras, synchronization statistics, and
  completion status.

PNG matching uses `sensor_msgs/Image.header.stamp`. Every camera must publish
nonzero timestamps from a common, increasing clock. Maximum spread defaults to
**5 ms** (`RECORD_SYNC_TOLERANCE_MS`). This does not trigger cameras or synchronize
hardware clocks. Unmatched messages are dropped rather than duplicated. The
matching queue holds at most 32 images per camera. Valid RGB8 images must have
positive dimensions and share one resolution; padded rows and odd dimensions
are supported. Missing cameras, invalid images, clock resets, resolution changes,
or prolonged loss of matched sets fail the capture. `RECORD_START_TIMEOUT_SEC`
defaults to 15 and `RECORD_STALL_TIMEOUT_SEC` to 5.
If the queue byte budget fills, the matcher reserves a future exposure and
holds one candidate per camera, avoiding eviction of matching headers during
unequal delivery delays. It never replaces exposure stamps with receipt times.
Failed manifests include the closest complete candidate's header spread and
timestamps, last received header timestamps, and subscription reliability.
`max_skew_ns=0` with `frames=0` is not evidence of synchronization.

Frame capture can run while a ROS bag is recording. Calibration excludes both
operations. Previews can remain running throughout. The former video recording
executable and its encoder/frame-rate settings have been removed.

## Calibration workflow

1. Make the rigid ChArUco board visible to every camera. Select **Run calibration**
   and move the board through varied positions and angles during capture.
2. The dedicated `calibration_tab_ros2_image_recorder` checks RGB8 images and equal
   resolutions, matches header timestamps, and writes synchronized lossless PNG
   sets directly from the topic messages. No video is recorded or unpacked, and
   the executable has no FFmpeg/video-encoder dependency. Defaults are 30 sets at
   500 ms spacing (about 15 seconds), controlled by `calibration_capture_frames`
   and `calibration_capture_interval_ms` in `cfg/CameraCalibrationSettings.json`.
   Use 3–999 sets.
3. The original native `Multi_Camera_Calibration` runs on those images and a copy
   of the settings. No code in the `multi-camera-calib` submodule is modified.
4. **Validate after calibration** is enabled by default. Turn it off when the
   board cannot be visible to every camera at once. The browser remembers the
   choice; the stage is marked **skipped** and the solve becomes the latest result
   for the 3D viewer, clipboard, and enabled ROS calibration publishers.
   With validation enabled, keep the board visible. `check_calibration.py` receives a
   new synchronized ROS image set, detects shared ChArUco corners, undistorts
   observations, triangulates them, and reprojects through each camera's full
   pose and lens distortion. At least four shared corners in all cameras are
   required. The preview shows individual camera tiles with neutral detected
   circles. It also estimates the board pose independently in each camera and
   projects each estimate into every view as colored crosses, with a matching
   source-camera serial legend. Click a tile for its HD image and zoom controls.
5. With validation enabled, a candidate is published after validation passes. The default mean
   reprojection limit is **5 px**, configurable through
   `CALIBRATION_MAX_REPROJECTION_ERROR_PX`. The GUI shows the measured error.

Every attempt has a new `data/calibration/<session>/` directory containing its
settings snapshot, capture images/timestamps, candidate calibration, validation
report and annotated images when validation runs. Captures live in `capture/images/`. PNG names are exactly
`cam<serial>-0001.png`, etc., as expected by the unchanged calibrator. The capture
executable also implements the one-shot Record frame action via `--frame`.
PNG pixel values are preserved exactly (RGB/BGR channel ordering is adapted for
OpenCV's writer), with no resizing, white balancing, or lossy compression. Padded
ROS rows and odd image dimensions are supported for PNGs. A failed set is removed
without deleting previous complete sets. `session.json` identifies `capture_format:
"png"`, the image directory, resolution, frame count and source camera IDs.

The GUI checks the capture manifest and every expected PNG before invoking
`Multi_Camera_Calibration <capture>/images <settings-snapshot>`. Missing or invalid
PNG files stop the capture stage; there is no FFmpeg extraction stage.

For standalone capture, in a container shell with the ROS environment sourced:

```sh
/opt/mccs/ros2/lib/ros2_multicam_interface/calibration_tab_ros2_image_recorder \
  /home/docker/workspace/cfg/CameraCalibrationSettings.json \
  /home/docker/workspace/data/calibration/manual-capture
```

Omit the output argument to use `CALIBRATION_OUTPUT_DIR`, or a unique new directory
under `${CALIBRATION_DATA}/calibration/` if it is unset. The capture count/interval
use `calibration_capture_frames` and `calibration_capture_interval_ms` in the
calibration settings JSON. The older backend `record.sh`
and `calibrate.sh` entry points now invoke ROS PNG capture and solve directly from
its `images` directory as well. They accept an explicit capture directory or use
`CALIBRATION_OUTPUT_DIR` (default `${CALIBRATION_DATA}/calib_images`). Use a new
directory on every capture; no stored images or videos are deleted automatically.

Calibration capture samples synchronized sets at least **500 ms apart** rather
than saving every incoming topic message. `calibration_capture_interval_ms`
defaults to 500; smaller positive values are raised to 500, and larger intervals
are honored. The recorder compares every camera's timestamp with its last saved
frame and also enforces the elapsed-time interval, so irregular arrivals or fast
bag replay cannot produce a burst of closely spaced captures. With the default
30 sets, the first-to-last capture span is at least 14.5 seconds.
`session.json` records the effective `capture_interval_ns`; each row of
`frame_timestamps.jsonl` includes `capture_elapsed_ns` and the source timestamps
for auditing the spacing. A one-shot Record frame does not wait for this interval.

Configure both capture settings in `cfg/CameraCalibrationSettings.json`:

```json
"calibration_capture_frames": 30,
"calibration_capture_interval_ms": 500
```

The interval is in milliseconds (500 = 0.5 seconds; up to 60000), and the frame
count must be an integer from 3 to 999. Every run reads these settings afresh and
retains them in its settings snapshot and capture manifest. No restart is needed
for subsequent frame-count or interval edits. For old JSON files that omit the
fields, the recorder still accepts `CALIBRATION_CAPTURE_FRAMES` and
`CALIBRATION_CAPTURE_INTERVAL_MS` as fallbacks, then uses defaults of 30 and 500.
JSON values always take precedence; Compose no longer configures these through
the environment.

Calibration results are stored directly in
`data/calibration/<timestamp>/Calibration<width>x<height>.json`, alongside
`settings.json`, `result.json`, `capture/`, `heatmaps/`, and optional `validation/`.
The native solver uses that timestamp directory as its `savedir`. Successful
validation, or a successful solve with validation disabled, atomically updates `data/calibration/latest.json` to select the
published result. Each attempt retains its own files; no shared `data/logs` copy
or archive directory is needed. Failed attempts leave the published path intact.

**Quick validation** checks the published calibration using new ROS images,
without recapturing a dataset or solving again. It records the validation in a
new timestamp directory and keeps the existing calibration and heatmaps selected.
Calibration status and logs survive navigation between tabs. **Cancel calibration**
stops the current process without publishing an incomplete result. The 3D view
and Copy calibration actions use the latest published result. If the index is
missing, recovery selects a successful timestamped result, skipping failed attempts.

For an older installation, migrate stored files once before starting the updated
server:

```sh
python3 ros2_ws/src/ros2_multicam_interface/scripts/migrate_calibration_layout.py data
```

This moves session `logs/Calibration*.json` files up one level, retains unique
legacy results from `data/logs` in folders named using their recorded timestamps,
updates saved paths, and removes verified duplicate copies. It removes old log
directories only when they are empty. Running it again is safe.

The validation script can also run directly inside the container:

```sh
/opt/mccs/python/bin/python3 \
  /opt/mccs/ros2/lib/ros2_multicam_interface/check_calibration.py \
  "$CAMERA_CALIBRATION_FILE" /tmp/validation \
  --calibration-file "/home/docker/workspace/data/calibration/<timestamp>/Calibration1024x768.json"
```

## APIs on the GUI port

| Endpoint | Behavior |
| --- | --- |
| `GET /` | MCCS React GUI |
| `GET /healthz` | GUI health and preview-service availability |
| `GET /api/cameras` | Configured/online/preview counts and per-camera statistics |
| `GET /api/cameras/<index>/stream` | Framed HEVC or H.264/fMP4; 503 before encoder readiness |
| `GET /local-api/camera-stream/status?after=<log-id>` | Preview health, camera service name/busy state, and bounded logs |
| `POST /local-api/camera-stream/start` | Call camera acquisition SetBool service with `data: true` |
| `POST /local-api/camera-stream/stop` | Call camera acquisition SetBool service with `data: false` |
| `GET /local-api/config` | Read-only ROS and calibration configuration |
| `GET /local-api/system/status` | Workstation CPU percentage, used/total RAM bytes, sample time; sampled every 3 seconds |
| `GET /local-api/recorder/config` | Discovered topics, camera defaults, storage, timestamp/time zone |
| `GET /local-api/recorder/status?after=<log-id>` | Recording state, progress, errors, logs |
| `POST /local-api/recorder/start` | Start an MCAP ROS bag: `{saveDirectory, topics}`; omitted topics default to configured cameras |
| `POST /local-api/recorder/stop` | Finalize and stop the ROS bag |
| `POST /local-api/recorder/frame` | Save one synchronized PNG set: `{saveDirectory}` |
| `POST /local-api/calibration/run` | Start capture → calibration → optional validation: `{delaySeconds, validate}`; `validate` defaults to `true` |
| `POST /local-api/calibration/validate` | Validate the latest calibration with ROS images |
| `POST /local-api/calibration/cancel` | Cancel the current calibration attempt |
| `GET /local-api/calibration/status?after=<log-id>` | Stages, progress, result, logs |
| `GET /local-api/calibration/latest-json` | Latest published camera parameters |
| `GET /local-api/calibration/result` | Latest validation preview |

Camera metadata includes `online`, `preview_active`, `input_fps`, `stream_fps`,
`publisher_count`, `received_frames`, `encoded_frames`, `invalid_frames`, and
`last_image_age_ms`. `ready` means a valid input image is available; `online` means recent
image traffic. `fps` reports the configured overview frequency cap.

## Production and development images

| Image target | Purpose | Startup |
| --- | --- | --- |
| `runtime` (default Compose) | Installed ROS executables, calibration solver, Python validation, prebuilt React GUI, Node API | Sources ROS and executes the server; no dependency installation or application builds |
| `devel` (explicit override) | Runtime dependencies, GCC/CMake/colcon/npm, source workspaces, Vite | Incremental ROS build, locked frontend dependency installation, API and hot-reload GUI |

The production stage uses `ros:jazzy-ros-core-noble`. Build stages use the
compiler-equipped ROS base image. The runtime has no GCC, make, colcon, npm, or
frontend `node_modules`; ROS core retains its packaged CMake dependency. C++
source/workspaces are not copied or mounted into the production image. The
Python dependencies and all application binaries are installed during image
construction. `mccs-check-runtime` checks their presence, shared libraries, imports,
and compiler/build-runner separation as part of the image build.

Only configuration and data directories are mounted in production. Their host
locations can be changed through `MCCS_CONFIG_DIR` and `MCCS_DATA_DIR`. Compose
requires those directories to exist and never silently creates root-owned bind
paths. Runtime data ownership follows the `.env` UID/GID settings. `.env.example`
contains only the current ROS settings; obsolete direct-camera variables are not
used. The packaged configuration also allows the image to launch without a
source checkout when run directly with Docker.

Production and development containers run as the configured non-root UID/GID,
drop all Linux capabilities, and enable `no-new-privileges` to prevent gaining
privileges through setuid programs or file capabilities. Root is used only during
image construction to install dependencies; the application needs only write
access to its data directory (and mounted source directories in development).

Normal use remains:

```sh
docker compose build
docker compose up -d
```

`pull_policy: never` uses the locally built or loaded image. A built image starts
without dependency downloads, and the GUI stays available while topics are
offline. After loading a transferred image, `docker compose up -d --no-build`
explicitly disables image building too.

## Development

Stop production before using its default ports. Then use the explicit override:

```sh
docker compose down
docker compose -f docker-compose.yaml -f docker-compose.devel.yaml up -d --build
```

Open the GUI on the usual **http://localhost:5173**. The development entrypoint
builds the ROS package, installs frontend dependencies from the lockfile, and
starts the API plus Vite. It does not require shell commands inside the container.
Frontend changes reload automatically. To rebuild C++ or restart the Node API
after source changes:

```sh
docker compose -f docker-compose.yaml -f docker-compose.devel.yaml restart
```

The ROS workspace is mounted at `/workspaces/ros2_ws`; frontend/API source is
mounted at `/workspaces/mccs-web`. Development build products use separate
`build/devel`, `install/devel`, and `log/devel` paths, preserving other local ROS
build layouts. `node_modules`, frontend `dist`, and generated ROS directories are
ignored by Git and excluded from Docker's source context.

The development GUI uses `PORT` (5173); its API uses `MCCS_API_PORT` (5175), and the
ROS streamer uses `STREAMER_PORT` (8080). Vite proxies API/health requests, so
browsers still use one GUI origin. If running production and development
side-by-side, give all three ports distinct unused values and use a separate
Compose project name.

For a development shell without triggering the entrypoint's automatic build:

```sh
docker compose -f docker-compose.yaml -f docker-compose.devel.yaml run --rm \
  --entrypoint /ros_entrypoint.sh multicamstudio bash
```

The shared development image already contains the unmodified calibration binary,
OpenCV headers/libraries, Python validation dependencies, and native build tools.
For manual native work, source Jazzy and use colcon; installed scripts and
executables live in `install/devel/lib/ros2_multicam_interface` for the automated
merged install. The compatibility `build/modules/MultiCamStudio/build_install.sh`
and `start.sh` now invoke the production Docker build and Compose launch.

To return to the prebuilt production image:

```sh
docker compose -f docker-compose.yaml -f docker-compose.devel.yaml down
docker compose up -d
```

## Publishing the latest camera transforms

Set `PUBLISH_CALIBRATION_TF=true` in `.env` to start `mccs_calibration_tf` with the
container. It publishes the latest accepted camera poses (validated or explicitly
computed with validation disabled) on `/tf`, restarts
after a successful calibration or quick validation, and stops after a failed
quick validation. The validation block persists across container restarts until
a successful calibration or validation clears it. The default is disabled.

`PUBLISH_CALIBRATION_CAMERA_INFO=true` independently enables
`mccs_calibration_camera_info`. It publishes standard `sensor_msgs/CameraInfo`
messages at 10 Hz under
`CALIBRATION_CAMERA_INFO_TOPIC_BASE=/mccs/calibration/info`, one topic per camera:
`<base>/camera_<serial>`. `CALIBRATION_CAMERA_INFO_RATE_HZ` adjusts the rate.
Messages preserve full-resolution intrinsics and distortion; `R` is identity and
`P` is `[K | 0]`. This node shares TF's restart, failed-validation stop, and
persistent blocking behavior. It uses the same optical frame prefix and
publication-time timestamps, rather than image-acquisition timestamps.

Frames are `camera_<serial>_optical_frame`, with `main_cam_serial` as their parent.
Set `CALIBRATION_TF_TRANSLATION_SCALE` to convert the board's physical unit into
metres (default `0.001`, for millimetres). `CALIBRATION_TF_FRAME_PREFIX` defaults to
`camera_`; `CALIBRATION_TF_RATE_HZ` defaults to 10. The full lifecycle, frame
conventions, and cached-transform behavior are described in the
[calibration tutorial](../docs/tutorials/calibration.rst).

## Tests

### Calibration transform publisher

The math tests run without ROS:

```sh
python3 ros2_ws/src/ros2_multicam_interface/test/test_calibration_tf.py
```

In a rebuilt development image, run the real publisher/subscriber test:

```sh
docker run --rm --network none -e ROS_DOMAIN_ID=149 -e MCCS_TEST_ROS_TF=1 \
  -v "$PWD/ros2_ws/src/ros2_multicam_interface/test:/tests:ro" \
  mccs-ros2-devel:jazzy /opt/mccs/python/bin/python3 /tests/test_calibration_tf.py
```

It checks pose direction with a nonidentity reference, metre conversion,
quaternions at 180 degrees, invalid matrices, persistent validation blocking,
real `/tf` messages, process replacement, and graceful shutdown. The web tests
also cover publication after calibration and stop/recovery after validation.

Camera-info conversion tests run with
`python3 ros2_ws/src/ros2_multicam_interface/test/test_calibration_camera_info.py`.
For real ROS messages, run the same Docker test command with
`MCCS_TEST_ROS_CAMERA_INFO=1` and `/tests/test_calibration_camera_info.py` instead.
These tests verify per-camera topics, full-resolution metadata, distortion
models, calibration replacement, independent publication without TF, and stop.

### Recorded corner coverage heatmaps

Every full calibration computes ChArUco corner coverage after synchronized PNG
capture and before solving. Images and a machine-readable summary are saved in
`data/calibration/<timestamp>/heatmaps/` as `cam<SERIAL>.svg` and `summary.json`.
SVG cells, labels, and legend are vectors. Text uses `Inter, system-ui, sans-serif`,
matching the UI font stack and staying sharp when enlarged. Existing PNG reports
remain readable by the API.
`summary.json` contains the per-camera image filenames, detected-frame and corner
counts, grid counts, and coverage percentages. The API reads it to discover the
images and populate thumbnail statistics without repeating corner detection.
They remain available if solving or validation fails. Quick validation retains
the last recording's heatmaps rather than replacing them with a single live view.
The GUI shows the recorded session and thumbnails below Calibration guide and
Validation preview, above Calibration output. Click a thumbnail to enlarge it;
click again or press Escape to close.

The script uses the same board geometry, legacy ChArUco layout, dictionary, and
marker border setting as ROS validation. A 32-column grid counts each frame at
most once per cell, wherever actual pattern corners were detected. Brightness
uses a scale from zero to all recorded frames. Grid coverage is the fraction of
cells visited by any detected corner; border coverage uses cells whose centers
lie in the outer 10% of the image. Black areas have no detected corner samples;
the rectangle marks the border band. The plot labels the central region as
Inner and the border band as Outer. Empty detections still produce a labeled
heatmap, so a bad camera view is visible rather than omitted.

To generate heatmaps for an existing recording without ROS, use Python with
NumPy and OpenCV 4.7+ providing `cv2.aruco.CharucoDetector` (production pins 4.10):

```sh
python3 ros2_ws/src/ros2_multicam_interface/scripts/calibration_heatmaps.py \
  data/calibration/<timestamp>
```

It reads the session's `settings.json` and `capture/images/` without changing
the recordings or calibration parameters. `--settings` overrides the settings
file and `--grid-columns` adjusts spatial binning. `--images` supplies an existing PNG
directory for manual calibration runs. On startup, the API also
discovers heatmaps generated offline in existing timestamp directories.

The offline regression test generates real ChArUco images at the center and
border, plus an empty camera view:

```sh
python3 ros2_ws/src/ros2_multicam_interface/test/test_calibration_heatmaps.py
python3 ros2_ws/src/ros2_multicam_interface/test/test_validation_detection.py
```

The validation detection test checks repeated marker IDs using real synthetic
boards, previews containing only affected camera images with duplicates boxed
in red and no text overlays, and normal board detection and missing-board errors.

### Streamer and workflow tests

Synthetic ROS images verify rates, input validation, real HEVC/H.264 decoding, padded
RGB rows, publisher-vs-image liveness, offline timeouts, and recovery. Preview media
time skips gaps at or above the configured image-inactivity timeout and resumes with a
keyframe, so camera stop/start does not leave an hours-long jump in an existing
MP4 session. Active input timing is preserved; calibration uses ROS timestamps
independently. `test_preview_timeline.cpp` simulates 20-hour and repeated stops
without waiting; it runs as the CTest `preview_timeline` when `BUILD_TESTING` is on.

```sh
docker build -f build/Dockerfile --target builder -t mccs-ros2-test:jazzy .
docker run --rm -e ROS_DOMAIN_ID=123 \
  -v "$PWD/ros2_ws/src/ros2_multicam_interface/test:/tests:ro" \
  mccs-ros2-test:jazzy python3 /tests/test_streamer.py
```

Production web-server tests cover static assets, stream proxying, configuration,
camera service calls/failures, preview lifecycle, and crash recovery:

```sh
docker build -f build/Dockerfile --target frontend-builder -t mccs-web-test .
docker run --rm mccs-web-test npm test
```

The real camera-service client is tested with a synthetic SetBool server in an
isolated ROS domain (no physical cameras are controlled):

```sh
docker run --rm --network none -e ROS_DOMAIN_ID=133 \
  -v "$PWD/ros2_ws/src/ros2_multicam_interface/test:/tests:ro" \
  mccs-ros2:jazzy python3 /tests/test_camera_control.py
```

`frontend/tests/browser-camera-controls.mjs` uses Playwright/Chrome and built
frontend assets at `MCCS_TEST_DIST` (default `/app-dist`), with a writable
`/artifacts` directory. It serves the GUI with synthetic APIs and checks every tab's
controls, state changes, service output, pending requests across navigation,
rejection, monitoring recovery, mobile layout, and 3D rotation with mouse and
touch input, including touch release and cancellation.

`frontend/tests/browser-smoke.mjs` runs with Playwright 1.56.1 and Google Chrome
installed (the default browser channel is `chrome`) in a separate test environment. It checks real video decoding,
measured rates, missing-feed recovery, and Settings. Set
`BASE_URL` to the running GUI and provide a writable `/artifacts` directory for
the screenshot. These browser tests require camera publishers with valid images.

`frontend/tests/browser-stream-compatibility.mjs` uses the same Playwright/Chrome
environment and `MCCS_TEST_DIST`, with synthetic H.264 streams and no ROS or camera
dependencies. It checks visible source videos, first-frame focus overlays,
histograms, and standard/managed MediaSource selection. It simulates Safari's
hidden-video restriction and managed streaming demand; it does not replace a
physical iPad check. Set `MCCS_TEST_STREAMER` to the path of
`camera_tab_ros2_web_streamer.cpp` to also test its embedded standalone viewer.

### Recording and calibration regression tests

These tests use synthetic ROS publishers and temporary data directories; they
leave physical camera control and existing calibration outputs untouched:

`test/test_image_reception.py` additionally simulates 5/10 Hz camera rigs with
up to one second of unequal delivery lag and a deliberately small capture buffer.
It checks exact exposure-header matching, seven-camera and high-resolution
capture, shared JPEG previews without extra raw subscriptions, custom-topic
previews, actual offline expiry, and rejection of incompatible timestamps.
Mount the package (including its scripts), and use a separate ROS domain:

```sh
docker run --rm --network host -e ROS_DOMAIN_ID=187 \
  -e FASTDDS_BUILTIN_TRANSPORTS=UDPv4 \
  -v "$PWD/ros2_ws/src/ros2_multicam_interface:/tests:ro" \
  mccs-ros2:jazzy /opt/mccs/python/bin/python3 /tests/test/test_image_reception.py
```

```sh
docker run --rm -e ROS_DOMAIN_ID=125 \
  -v "$PWD/ros2_ws/src/ros2_multicam_interface/test:/tests:ro" \
  mccs-ros2:jazzy /opt/mccs/python/bin/python3 /tests/test_rosbag.py

docker run --rm -e ROS_DOMAIN_ID=126 \
  -v "$PWD/ros2_ws/src/ros2_multicam_interface/test:/tests:ro" \
  mccs-ros2:jazzy /opt/mccs/python/bin/python3 /tests/test_recorder.py

docker run --rm \
  -v "$PWD/ros2_ws/src/ros2_multicam_interface/test:/tests:ro" \
  mccs-ros2:jazzy /opt/mccs/python/bin/python3 /tests/test_calibration_math.py

docker run --rm -e ROS_DOMAIN_ID=127 \
  -v "$PWD/ros2_ws/src/ros2_multicam_interface/test:/tests:ro" \
  mccs-ros2:jazzy /opt/mccs/python/bin/python3 /tests/test_calibration_pipeline.py
```

The last test exercises the actual native solver and live ROS validation end to
end, including quick validation, resolution rejection, publication preservation,
and HTTP ROS bag controls with simultaneous PNG frame capture. The Node test suite also covers cancellation,
mutual exclusion, archival, and process failure. `tests/browser-stage3.mjs` checks
branding, real Record controls, and Calibration controls with Chrome. It creates
a short, timestamped verification bag and PNG frame set under `data/test/ros2-stage3-verification`.

### Production cold-start verification

Build the default image, then run this test without any network interface or
application source mount (only the test runner is mounted):

```sh
docker run --rm --network none \
  -v "$PWD/ros2_ws/src/ros2_multicam_interface/test:/tests:ro" \
  mccs-ros2:jazzy /opt/mccs/python/bin/python3 /tests/test_runtime.py
```

It checks runtime artifacts, absence of native compilers/application build
runners, two consecutive offline GUI starts, persistent preview monitoring, graceful
shutdown, and unchanged binary timestamps. The production image also runs
`mccs-check-runtime` during construction; it can be rerun with
`docker compose exec multicamstudio mccs-check-runtime`.

## Large-camera previews and native detail

The preview accepts the original RGB8 images but encodes a separate, bounded
presentation image. Grid overviews retain the entire frame, preserve its aspect
ratio, never upscale, and fit within the HD limit of 1280 × 720 pixels
(720 × 720 for square cameras). Focus peaking runs on those downscaled overview
pixels, after resizing. `width`/`height` in camera metadata remain the original image dimensions; `preview_width`/`preview_height`
report the encoded dimensions. A valid input can be `ready` before an encoder is
allocated. Encoding begins when a stream viewer connects and its hardware/CPU
resources are released when the final viewer disconnects. All grid viewers share
one encoder and one latest full-resolution image per camera.

Clicking a live tile opens a separate detail session centered at that position.
The detail stream always encodes a **1920 × 1080** canvas at every zoom level,
including Fit, intermediate zooms, and small source images. The camera image keeps
its original aspect ratio inside that canvas, with centered letterboxing where
needed. At **1:1**, square cameras use
1080 × 1080 crops, 4:3 cameras use 1440 × 1080 crops, and 16:9 cameras can use
1920 × 1080 crops. The grid tiles use that same source aspect ratio.
Dragging pans the crop; the wheel/slider zooms between **Fit** and **1:1**. Fit
shows the complete image without changing its aspect ratio; zoom uses a uniform
crop scale on both axes. Crop dimensions are rounded to even pixels. ROI updates keep
the encoder dimensions and MP4 session unchanged. Detail focus peaking filters only
the decoded crop, with a matching Full-HD processing limit; it does not filter the
full-resolution source image. Both focus overlays preserve video aspect ratio.
Background tiles stop encoding
while a detail view is open; hidden tabs and offscreen tiles also release their
streams. Escape or the close button returns to the grid. Demo assets use local
playback and do not request live ROI sessions.

Set `STREAMER_PREVIEW_FPS=10` in `.env` for the maximum grid preview frequency and
`STREAMER_DETAIL_FPS=20` for the maximum expanded/zoomable preview frequency.
These are the defaults; both settings accept 1–30 Hz and do not duplicate slower
source frames. After changing them, run `docker compose up -d --force-recreate`
to pass the new limits into the preview process. `STREAMER_ENCODER`
accepts `libx264`, `h264_nvenc`, `hevc_nvenc`, or `auto`. Auto attempts H.264 NVENC
then CPU H.264. The GPU Compose override now tries H.264 NVENC with CPU fallback for broad browser
compatibility and rigs with limited hardware encoder sessions. Crop/resize and RGB-to-YUV conversion happen together on the CPU
before encoding; this implementation does not upload full-size frames for CUDA
resizing. Benchmark the intended camera rate, CPU, GPU and driver on each rig.
The camera-to-ROS transport still carries full-resolution input at its source rate.

Each incoming preview topic has a dedicated ROS executor and receiver thread,
in addition to its existing encoder worker. Large image delivery on one camera
therefore does not block reception from the other cameras. The same per-topic
intake runs in synchronized PNG frame/calibration capture; timestamp matching and
PNG writing run separately from those receivers. Subscription depth remains one
and the PNG synchronization history keeps its existing byte budget.

The Record tab's MCAP capture also uses one native ROS receiver thread per selected
topic, including non-image topics and publishers that appear after recording
starts. Serialized messages go into one shared rosbag2 writer with its asynchronous
100 MiB double-buffered cache. Stop joins the receivers, flushes the cache, and
writes normal MCAP/ROS bag metadata. The Python wrapper still provides the GUI's
progress events and session manifest; `ROS_BAG_RECORDER_EXECUTABLE` can override
the native executable next to `record_rosbag.py`.

The stream API supports:

- `GET /api/cameras/<index>/stream`: shared overview.
- `GET /api/cameras/<index>/stream?view=detail&session=<unique-id>&x=0.5&y=0.5&zoom=4.69`:
  viewer-specific detail from the shared input. Centers are normalized source
  coordinates. Output is fixed at 1920 × 1080; legacy `width`/`height` parameters
  do not change the Full-HD canvas.
- `POST /api/cameras/<index>/roi?session=<id>&x=0.6&y=0.4&zoom=3`:
  update only crop center/zoom. Output dimensions belong to the initial session.

At most two detail connections run concurrently per service; additional requests
receive 503. Sessions use separate crop state and never create extra ROS image
subscriptions. Encoder capability/session exhaustion is reported through existing
preview errors; auto can fall back to software encoding. The browser caps control
updates at 10 Hz and stops them when the detail view closes.

Full-resolution PNG capture and calibration are independent of all preview modes.
`RECORD_BUFFER_MIB` defaults to 1024 and bounds queued image payload across the rig,
with at least one frame per camera and at most 32 per camera. A current capture set,
image conversion buffers and DDS allocations need additional memory; the minimum
complete image set can exceed a smaller configured budget. DDS subscription depth
is two for capture and one for previews. Validation uses the same native recorder.
Configured calibration live monitors poll cached 480 × 360 JPEG snapshots at
`GET /api/cameras/<index>/snapshot`, sharing the streamer's existing raw input.
The response includes original dimensions and image age; offline cameras return
503. Custom topics outside the configured rig still need a separate subscriber.
Saving at 1 Hz reduces
output frequency but does not reduce source ROS traffic or guarantee PNG/disk
throughput for eight 25 MP cameras.

Validation saves an independent image for every camera, bounded by 1920 × 1080
without upscaling or changing aspect ratio, plus thumbnails bounded by 320 × 180.
The compact preview grid shows three columns on desktop and two on mobile,
with images displayed at up to 160 × 90. Click a camera tile to open that camera
in a fullscreen viewer with zoom, actual-size and fit controls. Hold the left
mouse button and drag the zoomed image to pan, or use the scrollbars. Left/right arrows
and the Left/Right keys cycle through camera perspectives, returning to the first
after the last. Switching cameras resets zoom to fit. Neutral circles show detections. Thin, enlarged
crosses show the board poses estimated from every source camera, projected into
the displayed camera using the calibrated transforms and lens distortion.
The report's `camera_colors` maps source serials to colors; `preview_views` lists
the HD and thumbnail files. A matching legend appears below the grid and in the
viewer. The mean error still measures triangulated reprojections in original
image pixels. A bounded mosaic is retained for older clients. Run Quick
validation to generate individual HD views for a legacy saved result.

The additional native/ROS regression is `test/test_preview_rigs.py`. It checks a
real 5064 × 5064 RGB8 image, bounded overview encoding, original-pixel ROI colors,
panning without MP4 reconnection, viewer cleanup, and a single source subscription.
Its DDS test environment needs sufficient shared-memory segment capacity for
77 MB messages. `--check-encoder libx264 5064 5064 8` exercises eight bounded overview
encoders without ROS transport. These are correctness checks, not throughput
benchmarks or substitutes for testing the target workstation.

`test/test_topic_worker.cpp` verifies dedicated, stable thread identities,
continued processing while another topic callback is blocked, exception reporting,
and immediate idle shutdown; it runs as CTest `topic_worker`. The end-to-end
`test/test_multicamera_threads.py` supplies four synthetic 2096 × 1476 RGB8 topics
at up to 15 Hz while decoding all four previews, recording an MCAP bag, and saving
three calibration PNG sets. It checks full-resolution pixels, source timestamp
matching, bag contents, and graceful shutdown. Run it with the same container
flags as the large-image regression below, replacing `test_preview_rigs.py` with
`test_multicamera_threads.py` and selecting an image rebuilt with these changes.

To run the large-image regression reproducibly in an existing development image:

```sh
docker run --rm --network none --shm-size=4g \
  -e ROS_DOMAIN_ID=138 -e FASTDDS_BUILTIN_TRANSPORTS=DEFAULT \
  -e FASTRTPS_DEFAULT_PROFILES_FILE=/tests/fastdds-large-image-test.xml \
  -v "$PWD/ros2_ws/src/ros2_multicam_interface/test:/tests:ro" \
  mccs-ros2-devel:jazzy /opt/mccs/python/bin/python3 /tests/test_preview_rigs.py
```

The XML is an isolated test profile, with room for a 77 MB RGB message and its
publisher, preview and recorder participants. It is not automatically applied to
production publishers. Set `TEST_UNAVAILABLE_NVENC=1` in a container without GPU
devices to also verify encoder-allocation failures remain retryable.

### Single-camera calibration regression

The single-camera tab shares the PNG capture engine and board settings. Its
solver and heatmaps use the existing OpenCV Python runtime. Development runs
can override the solver with `SINGLE_CAMERA_CALIBRATION_SCRIPT`.

Offline solver checks and ROS pipeline checks (using synthetic images):

```sh
/opt/mccs/python/bin/python3 src/ros2_multicam_interface/test/test_single_camera_calibration.py
/opt/mccs/python/bin/python3 src/ros2_multicam_interface/test/test_single_camera_pipeline.py
```

The ROS check requires Node and a built `calibration_tab_ros2_image_recorder`.
Set `ROS_CALIBRATION_RECORDER_EXECUTABLE` when testing a development build. It
verifies selection of a discovered image topic, original PNG pixels, capture
spacing, intrinsic-only JSON, and a one-camera coverage heatmap.
`tests/workflows.test.mjs` in the frontend covers API lifecycle, cancellation,
exclusion of overlapping recordings, and preservation of successful results.
`tests/browser-single-calibration.mjs` runs in the Playwright image with `DIST`
pointing to the production GUI build and `/artifacts` writable for screenshots.

The shared calibration monitor uses `calibration_live.py` for low-resolution
JPEG previews and background analysis of recorded PNGs. `CALIBRATION_LIVE_SCRIPT`
overrides its installed path in development. Preview workers stop after their UI
lease expires and remove their temporary files. Run
`src/ros2_multicam_interface/test/test_calibration_live.py` for incremental-coverage/reset checks; the single
camera pipeline regression also verifies live previews and coverage during capture.
