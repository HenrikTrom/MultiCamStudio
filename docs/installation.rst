Installation
============

Prepare the workstation
-----------------------

Use a Linux workstation with Docker Engine and the Docker Compose plugin.
Follow Docker's `installation instructions <https://docs.docker.com/engine/install/>`_
and `Linux post-installation instructions
<https://docs.docker.com/engine/install/linux-postinstall/>`_ to configure access
for your normal user account.

Camera publishers run separately. Before starting MCCS, check that they meet the
:doc:`camera-interface` requirements and can communicate with the workstation.

Clone the repository
--------------------

.. code-block:: sh

   git clone --recurse-submodules https://github.com/HenrikTrom/MultiCamStudio.git
   cd MultiCamStudio

For an existing checkout, initialize its recorded submodule versions:

.. code-block:: sh

   git submodule update --init --recursive

Configure the environment
-------------------------

On a new host, copy the example configuration. Preserve an existing ``.env`` when
updating an installation.

.. code-block:: sh

   cp .env.example .env
   id -u
   id -g

Set ``UID`` and ``GID`` to the numbers returned by these commands. Match the ROS
domain and topic template to your camera publishers. For example:

.. code-block:: ini

   UID=1000
   GID=1000
   MCCS_PORT=5173
   MCCS_LOCALHOST=false
   ROS_DOMAIN_ID=97
   ROS_IMAGE_TOPIC_TEMPLATE=/grasshopper/camera_{serial}/image_raw
   ROS_CAMERA_CONTROL_SERVICE=/camera/start_stop
   STREAMER_PREVIEW_FPS=10
   STREAMER_DETAIL_FPS=20
   STREAMER_TIMEOUT_SEC=3

``STREAMER_PREVIEW_FPS`` and ``STREAMER_DETAIL_FPS`` are maximum rates for the
grid and expanded previews. Both accept 1–30 Hz; slower camera input is not
duplicated. ``STREAMER_TIMEOUT_SEC`` sets image inactivity detection and histogram
expiry, with a default of three seconds.

The default host directories are ``cfg`` and ``data``. If you change
``MCCS_CONFIG_DIR`` or ``MCCS_DATA_DIR``, create those directories before launching
Compose.

Identify the cameras
--------------------

Edit ``cfg/CameraCalibrationSettings.json``. Keep the existing board settings and
replace the camera identifiers and main reference camera with your own values:

.. code-block:: json

   {
     "serial_numbers": ["19037266", "19246521", "20174578"],
     "main_cam_serial": "19037266"
   }

This is an excerpt, not a replacement for the complete settings file. Each
identifier must be unique, and ``main_cam_serial`` must identify a configured
camera. The order of ``serial_numbers`` determines the camera order in MCCS.

Build and launch
----------------

.. code-block:: sh

   docker compose build
   docker compose up -d

Open ``http://localhost:5173``, or the port selected by ``MCCS_PORT``.
Select **Documentation** in the sidebar for this guide, served locally at
``/docs/`` with offline search and images.
Camera topics appear as images arrive. Check that the header reports all
configured cameras online before starting synchronized capture or calibration.

Inspect logs and stop the application with:

.. code-block:: sh

   docker compose logs -f
   docker compose down

Access from laptops and tablets
-------------------------------

Set ``MCCS_LOCALHOST=false`` to allow other devices on the local network to open
the interface. Find the workstation's address with:

.. code-block:: sh

   hostname -I

On the other device, visit ``http://<workstation-ip>:5173``. Use the same network
and allow the configured GUI port through the workstation firewall. Set
``MCCS_LOCALHOST=true`` to restrict browser access to the workstation itself.

Browser access and ROS discovery are separate: a tablet only needs access to the
GUI port; the camera publishers need compatible ROS networking.

.. optional-figure:: IMG_4839.jpg
   :alt: Viewing camera images on a portable device while adjusting a lens.

   Use a laptop or tablet near the cameras for immediate feedback while focusing.

Apply configuration changes
---------------------------

After changing ``.env`` values, recreate the container:

.. code-block:: sh

   docker compose up -d --force-recreate

After application source changes, rebuild:

.. code-block:: sh

   docker compose up -d --build
