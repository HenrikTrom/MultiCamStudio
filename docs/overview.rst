Introduction and advantages
===========================

Motivation and challenges
-------------------------

Multi-camera systems support 3D reconstruction, motion analysis, behavioral
research, and robotics. Reliable measurements require more than synchronized
images: lenses need focusing, camera parameters need calibration, and the
calibration needs checking after a rig changes.

Maintaining separate tools for these tasks adds work for research groups,
especially when computer vision is not their main expertise. MCCS provides a
shared browser workflow for inspecting images, recording data, estimating camera
parameters, and validating the result.

Key advantages
--------------

Accessibility and deployment
~~~~~~~~~~~~~~~~~~~~~~~~~~~~

The application runs in Docker and is accessed with a browser. Researchers can
inspect a rig from the workstation or a tablet while adjusting a lens. No
dedicated client installation is needed on each viewing device.

Reproducibility and reliability
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Synchronized PNG capture, saved settings, timestamp records, and validation
reports make calibration sessions traceable. Coverage heatmaps help identify
camera regions that were not sufficiently represented during capture.

Modular architecture
~~~~~~~~~~~~~~~~~~~~

Camera acquisition stays in a separate ROS 2 publisher. MCCS consumes standard
image messages and can call an acquisition-control service. Camera hardware and
manufacturer SDKs can therefore be changed without replacing the browser tools.

The :doc:`camera-interface` describes the contract for a compatible publisher.

Use across research environments
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

The project grew from multi-camera research and collaborations in medical
research, psychology, and robotics. A shared workflow lets teams reorganize a
rig and repeat calibration without rebuilding their camera software.

Calibration accuracy and processing time depend on the lenses, synchronization,
board observations, and workstation. Inspect the validation result for each rig
and session rather than treating an example result as an accuracy guarantee.

.. optional-figure:: TUC2.png
   :alt: Multi-camera research setup at Clausthal University of Technology.

   A research camera setup at Clausthal University of Technology.

.. optional-figure:: back_projeced3d_2.png
   :alt: Calibrated camera geometry and reconstructed scene in a research setup.

   Inspecting camera geometry after calibration.

.. optional-figure:: back_projeced3d_1.jpg
   :alt: Back-projected calibration observations in a research camera setup.

   Comparing projected observations with camera images.

.. optional-figure:: SetupNew.jpg
   :alt: A multi-camera array surrounding an experimental workspace.

   A camera array arranged around an experimental workspace.

.. optional-figure:: rviz.png
   :alt: Camera geometry visualized in ROS tooling.

   Camera geometry in a ROS visualization environment.

Project and demo
----------------

Source code and issue tracking are available in the
`GitHub repository <https://github.com/HenrikTrom/MultiCamStudio>`_. Use the
**Open interactive demo** link in the sidebar to explore the interface, then
continue with :doc:`installation` for a live deployment.
