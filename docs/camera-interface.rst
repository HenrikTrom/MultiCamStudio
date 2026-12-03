Camera interface requirements
=============================

MCCS uses ROS 2 Jazzy as its camera interface. A separate publisher owns the camera
SDK, acquisition settings, and hardware triggering. MCCS subscribes to its images
and optionally requests acquisition start and stop.

.. optional-figure:: MCCS-Flowchart.svg
   :alt: Camera publishers send ROS 2 RGB8 images to MCCS and accept acquisition-control requests.

   MCCS connects to camera publishers through ROS 2 image messages and a control service.

ROS 2 images
------------

Publish one `sensor_msgs/msg/Image
<https://docs.ros.org/en/jazzy/p/sensor_msgs/msg/Image.html>`_ topic per camera.
Images must use ``rgb8`` encoding and contain complete rows. The ``step`` field
must be at least ``width * 3``; row padding is supported.

Use positive, even image dimensions for live previews. Synchronized PNG capture
requires equal dimensions across the configured cameras and nonzero, increasing
acquisition timestamps in ``header.stamp``. The publisher must provide the
synchronization; MCCS matches timestamps but does not synchronize camera exposure.

The default capture matching tolerance is five milliseconds, configured with
``RECORD_SYNC_TOLERANCE_MS`` in ``.env``. Choose it to match the acquisition system
and the timing accuracy your measurement needs.

Camera identification and topics
--------------------------------

MCCS uses persistent camera identifiers, normally serial numbers, rather than
hardware enumeration indices. List them in ``serial_numbers`` in the settings
JSON and use the same identifiers in the topic template.

The default template is:

.. code-block:: text

   /grasshopper/camera_{serial}/image_raw

For serial number ``19037266``, this becomes:

.. code-block:: text

   /grasshopper/camera_19037266/image_raw

``ROS_IMAGE_TOPIC_TEMPLATE`` must contain exactly one ``{serial}`` placeholder.
If an existing publisher uses another convention, change this template or remap
its topic. For example, append the following ROS arguments to the publisher's
launch command when it publishes a relative topic named ``image_raw``:

.. code-block:: sh

   --ros-args -r image_raw:=/grasshopper/camera_19037266/image_raw

Camera lifecycle management
---------------------------

An optional `std_srvs/srv/SetBool
<https://docs.ros.org/en/jazzy/p/std_srvs/srv/SetBool.html>`_ service controls
acquisition. Configure its name with ``ROS_CAMERA_CONTROL_SERVICE``.

.. list-table:: Acquisition service
   :header-rows: 1
   :widths: 20 80

   * - Request
     - Expected action
   * - ``data: true``
     - Start acquiring and publishing camera images.
   * - ``data: false``
     - Stop camera acquisition.

Return ``success`` and a useful ``message``. MCCS displays service responses in
its terminal. Without the service, image inspection still works; acquisition
must be controlled through the publisher's own tools.

The Start/Stop stream button controls acquisition, not ROS bag recording. Stopping
acquisition reduces camera traffic and processing load while MCCS remains open.

Networking and ROS distribution compatibility
---------------------------------------------

Match ``ROS_DOMAIN_ID`` and discovery settings between publishers and MCCS.
Preview and PNG subscriptions use best-effort sensor-data QoS and accept both
best-effort and reliable image publishers.

Publishers may run natively or in containers. Shared-memory transport requires
the same host and compatible IPC access. DDS can also carry images across a
network when discovery and transport settings permit it; high-resolution rigs
need sufficient bandwidth. Select a transport compatible with both processes
using ``FASTDDS_BUILTIN_TRANSPORTS`` when using Fast DDS.

.. note::

   **Docker troubleshooting:** On some setups, the camera-streaming container
   also needs host IPC for images to reach MCCS. Add ``ipc: host`` under the camera
   publisher's service in its Compose file (or use ``--ipc=host`` with
   ``docker run``), then recreate that container. MCCS's supplied Compose file
   already enables host IPC.

Jazzy is the supported application environment. Test other ROS distributions
against the actual message definitions, middleware, QoS, and discovery settings
in your rig before relying on them for capture.

Reference implementation
------------------------

The `FLIR Grasshopper USB3 camera interface
<https://github.com/HenrikTrom/multicam_flir_ros2_docker>`_ provides a Docker-based
reference publisher. Other cameras, including Basler devices, can be integrated
through the same ROS image and control interfaces.
