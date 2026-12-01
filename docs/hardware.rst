Hardware
========

Example configurations
----------------------

Choose a camera arrangement around the measurement volume, required detail,
occlusions, working distance, and synchronization needs. The configurations below
follow the planning examples in the Camera Setup document; MCCS connects through
the :doc:`camera-interface` rather than a particular manufacturer SDK.

.. list-table:: Camera arrangements
   :header-rows: 1
   :widths: 20 30 35 15

   * - Arrangement
     - Intended use
     - Example components
     - Planning estimate
   * - Top-view RGB
     - 2D tracking and object detection above a workspace
     - One Basler a2A5060-21g5cBAS and one Kowa LM12FC24M lens
     - About €3,000
   * - Top-view RGB-D
     - Depth and 3D localization using stereo and projected texture
     - Two of the example cameras and lenses, plus a structured-light projector
     - About €7,000
   * - Multi-camera array
     - Reconstruction with coverage from multiple viewpoints
     - Five or more example camera-and-lens pairs arranged around the workspace
     - About €3,000 per pair

These are illustrative estimates from the November 2026 setup notes, not current
vendor quotations. Verify optics, mounting, acquisition bandwidth, triggering,
and the separate reconstruction software against your experiment. MCCS provides
camera inspection, capture, and calibration; it does not itself implement a
general RGB-D or reconstruction pipeline.

Top-view RGB
------------

A single overhead camera provides a direct view of the working area. Select
mounting height and lens field of view together so the useful image area covers
the workspace at the detail required by the task.

.. optional-figure:: fig1.png
   :alt: A single top-view camera mounted above a working area.

   Example layout with one top-view camera.

Top-view RGB-D
--------------

Two cameras observe the workspace from different positions. A projected pattern
can provide texture for a separate stereo-matching pipeline. Calibrate the
cameras together and verify that the scene, exposure, and timing suit that
pipeline.

.. optional-figure:: fig2.png
   :alt: Two top-view cameras and a projector observing a working area.

   Example layout with two top-view cameras for stereo depth.

Multi-camera array
------------------

Multiple viewpoints help reduce occlusions and cover a measurement volume.
Arrange overlapping views so a calibration board can be observed throughout the
useful volume. Account for the combined ROS image bandwidth and recording load.

.. optional-figure:: fig3.png
   :alt: Several cameras arranged around an experimental working area.

   Example layout with cameras surrounding the working area.

Optional additions
------------------

The setup notes also describe an Intel RealSense D405 for close-up or in-hand
inspection, with an illustrative estimate of €330. Such a device needs a
compatible publisher and its own integration with the experiment.

A standard projector may be evaluated instead of a specialized structured-light
projector when its pattern control, brightness, and timing satisfy the chosen
depth-processing method.
