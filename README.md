# MultiCam Control Studio ROS2

A browser GUI for viewing ROS 2 Jazzy camera images, recording ROS bags and synchronized PNGs,
and calibrating multi-camera setups.

For a static showcase without ROS 2 or Docker, see the [GitHub Pages UI demo](https://henriktrom.github.io/MultiCamStudio/).
[Documentation](https://henriktrom.github.io/MultiCamStudio/docs/) covers
installation, ROS camera interfaces, tutorials, and hardware, with links back to
the demo. See [building the documentation](docs/README.md) to edit or preview it.

![Overview](/content/output.gif)


```sh
git clone https://github.com/HenrikTrom/MultiCamStudio.git
cd MultiCamStudio
git submodule update --init --remote --recursive
```

From a checkout with its submodules initialized:

```sh
docker compose build
docker compose up -d
```

Open **http://localhost:5173**. This launches the complete GUI and preview service.
Set `MCCS_LOCALHOST=false` in `.env` for access from other devices at
`http://<host-ip>:5173`, or `true` for localhost-only access.
The production image starts prebuilt code; it installs no dependencies and runs no
application build commands at startup.

![Overview](/content/MCCS-Flowchart.png)

For a new host, copy [.env.example](.env.example) to `.env`, set `UID`/`GID` to match
`id -u` / `id -g`, and match the ROS domain/topic template to your publishers. Keep
your existing `.env` when updating this checkout. Camera IDs and board settings are
in [cfg/CameraCalibrationSettings.json](cfg/CameraCalibrationSettings.json).

Every tab shows the topics-online dashboard and one grey camera stream button.
Set `ROS_CAMERA_CONTROL_SERVICE` in `.env` (default `/camera/start_stop`) to your
`std_srvs/srv/SetBool` camera acquisition service. Start sends `data: true`, Stop
sends `data: false`, and service output appears in each tab's terminal. Button
label follows incoming images: Start stream when all topics are offline, Stop
stream when any topic is online. The preview monitor stays running.
The stream button is disabled only when the camera control service is unavailable.
Stopping acquisition leaves Start enabled even when no images arrive.
Calibration, quick validation, and Record frame require images from every configured
camera; offline actions are greyed out with an explanatory message.

- **Streamer:** live RGB8 images, actual online-topic counts, input/preview rates,
  histograms, and focus peaking. Previews are capped at 30 Hz.
- **Record:** choose ROS topics with camera topics selected by default, then save
  an MCAP ROS bag. **Record frame** saves one synchronized, lossless PNG per camera.
  Outputs use timestamped directories under `data/recordings`.
- **Calibration:** lossless synchronized ROS RGB8 images saved directly as PNGs,
  the unchanged `multi-camera-calib`
  solver, and validation against new ROS images. Existing calibration versions are
  preserved before publishing a validated replacement.
  Each recording also produces per-camera corner coverage heatmaps, with clickable
  thumbnails above the calibration terminal to inspect coverage near image borders.

CPU encoding is the default. To use NVIDIA NVENC for previews
(with the NVIDIA driver and NVIDIA Container Toolkit configured on the host):

```sh
docker compose -f docker-compose.yaml -f docker-compose.gpu.yaml up -d --build --force-recreate
docker compose -f docker-compose.yaml -f docker-compose.gpu.yaml exec multicamstudio mccs-check-gpu
```

Plain `docker compose up -d` does not load the GPU override. Keep both `-f`
arguments when recreating a GPU installation. The override selects `hevc_nvenc`
for previews even if `.env` still contains a CPU preview default. ROS bag and PNG
recording preserve source images without video encoding. The check
encodes a synthetic image; no camera publishers are required. See
[GPU setup and troubleshooting](instructions.md#optional-gpu-encoding).
GPU previews use HEVC/H.265 (`hvc1`) and require browser/device HEVC support;
CPU previews retain H.264 (`libx264`).

Development is explicit and separate from normal startup:

```sh
docker compose down
docker compose -f docker-compose.yaml -f docker-compose.devel.yaml up -d --build
```

The development container builds the ROS workspace incrementally, starts the same
process API, and serves the GUI with frontend hot reload. To return to production,
stop that development configuration and run `docker compose up -d`.

See [installation and everyday use](instructions.md) for setup, recording,
calibration, updates, and troubleshooting. See [technical setup and development](ros2_ws/README.md)
for data formats, synchronization, Docker stages, APIs, and verification commands.
