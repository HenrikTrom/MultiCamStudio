MultiCam Control Studio
=======================

A modular platform for multi-camera research
--------------------------------------------

MultiCam Control Studio (MCCS) brings camera inspection, synchronized recording,
calibration, and validation into one browser interface. Camera publishers connect
through ROS 2, while a Docker application provides the tools used to prepare and
maintain a camera rig.

Open the `MCCS interface <../>`_ to follow along with the tutorials. In the public
demo, you can explore the interface without cameras. Follow :doc:`installation`
to connect your own system.

.. optional-figure:: Streamer.png
   :alt: MCCS Streamer tab with camera previews, RGB histograms, and focus peaking.

   Live camera inspection with histograms and focus peaking.

This guide follows the Camera Setup document: an introduction to MCCS, installation
and interface requirements, practical tutorials, and hardware configurations.

.. toctree::
   :caption: MultiCam Control Studio
   :maxdepth: 2

   overview
   installation
   camera-interface
   tutorials/index

.. toctree::
   :caption: Hardware
   :maxdepth: 2

   hardware

.. toctree::
   :caption: Project
   :maxdepth: 1

   licensing

About the demo
--------------

The demo plays prerecorded videos and displays a saved calibration. Streamer
controls, histograms, focus peaking, and the 3D viewer can be explored in the
browser. Camera acquisition, ROS bag recording, PNG capture, and calibration
execution require a live installation and are disabled in the demo.
