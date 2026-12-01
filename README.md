# MultiCam Control Studio ROS2

A browser GUI for viewing ROS 2 Jazzy camera images, recording ROS bags and synchronized PNGs,
and calibrating multi-camera setups.

[GitHub Pages UI demo](https://henriktrom.github.io/MultiCamStudio/)

[Documentation](https://henriktrom.github.io/MultiCamStudio/docs/)

## License and citation

You may use, modify, and redistribute MCCS, including for commercial purposes,
under the custom [MCCS Attribution and Citation License](LICENSE). Public work
using MCCS or presenting results obtained with it must credit **Henrik Trommer**
and cite the project:

> Henrik Trommer. *MultiCam Control Studio (MCCS).* https://github.com/HenrikTrom/MultiCamStudio

Include the version or commit used when available. Machine-readable citation
metadata is provided in [CITATION.cff](CITATION.cff). Redistributed copies must
retain the license and copyright notice. Third-party components retain their
own licenses. This is a custom license with a mandatory citation condition.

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

```sh
docker compose -f docker-compose.yaml -f docker-compose.gpu.yaml up -d --build --force-recreate
docker compose -f docker-compose.yaml -f docker-compose.gpu.yaml exec multicamstudio mccs-check-gpu
```

<!-- used in ... projects -->
<!-- EU - funded -->
<!-- if you find helpful, a star helps others to find this repo -->
<!-- if you use it in research, please use this citation -->
<!-- also Id be happy to link a photo of you multi-camera setup in this description -->
