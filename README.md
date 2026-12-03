# MultiCam Control Studio ROS2

A user friendly browser GUI for calibrating and setting up multi-camera setups. Uses ROS 2 Jazzy camera images, can recording ROS bags and synchronized PNGs.

[Demo](https://henriktrom.github.io/MultiCamStudio/)

[Documentation](https://henriktrom.github.io/MultiCamStudio/docs/)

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
Select **Documentation** in the sidebar for the bundled offline guide at
**http://localhost:5173/docs/**, including tutorials, images, and search.
Set `MCCS_LOCALHOST=false` in `.env` for access from other devices at
`http://<host-ip>:5173`, or `true` for localhost-only access.
The production image starts prebuilt code; it installs no dependencies and runs no
application build commands at startup.

![Overview](/content/MCCS-Flowchart.png)

## Features

* Full end-to-end multicamera calibration. Just click a button and move a board.
* Quick validation of previous calibration.
* Focus peaking to help focusing manual lenses.
* Live Multi-Scene Preview. Observe the entire setup from all angles.
* Web access on mobile platforms supports quick adjustment of manual lenses.
* Pattern heatmaps: Understand what part of the image is covered by the calibration pattern.
* Helps troubleshooting dublicate marker detections. 
* Export calibration to clipboard as JSON.
* Logs past calibration data using timestamps. 
* Docker-based implementation.
* ROS2 interface. Can be used as subscriber only.
* Publish latest extrinsic calibration as ROS2 static transformation.
* Publish latest intrinsic calibration as ROS2 camera info topic.
* Record ROSBAGs
* Record synchronized multi-views as PNGs.
* Works with high resolution (5064x5064p @ 5cams) and high framerates (2096x1436p, 100fps @ 7cams)
* Tested and reproduced in various configurations.

#### Coming soon

* Color Calibration
* Single intrinsic calibraion
* Stereo Calibration
* Hand-Eye Calibration

|  |  |
|:---:|:---:|
| <img src="docs/images/Streamer.png" width="350" alt="Streamer" width="350" alt="Camera setup"> | <img src="docs/images/calib-tutorial03.svg" width="350" alt="Streamer"> |
| <img src="docs/images/doublicate.png" width="350" alt="Research setup"> | <img src="docs/images/cam19421325.svg" width="350" alt="ROS visualization"> |
| <img src="docs/images/TUC2.png" width="350" alt="Research setup"> | <img src="docs/images/SetupNew.jpg" width="350" alt="ROS visualization"> |
| <img src="docs/images/IMG_4839.jpg" width="350" alt="Research setup"> | <img src="docs/images/rviz.png" width="350" alt="ROS visualization"> |



## License and citation

You may use, modify, and redistribute MCCS, including for commercial purposes,
under the custom [MCCS Attribution and Citation License](LICENSE). Public work
using MCCS or presenting results obtained with it must credit **Henrik Trommer**
and cite the project:

```bibtex
@misc{trommer2026mccs,
  author       = {Trommer, Henrik},
  title        = {{MultiCam Control Studio (MCCS)}},
  year         = {2026},
  howpublished = {\url{https://github.com/HenrikTrom/MultiCamStudio}},
  note         = {Software}
}
```
