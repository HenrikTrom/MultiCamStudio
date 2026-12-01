Calibrate and validate
======================

`Explore the Calibration demo <../../?tab=calibration>`_ to inspect an example
result. Running calibration requires a live installation.

Prepare the board and settings
------------------------------

Use a ChArUco board matching ``cfg/CameraCalibrationSettings.json``. Confirm the
board dimensions, dictionary, marker-to-square ratio, border settings, and
physical square size. Keep the board flat and use a consistent physical unit.

Check that all configured cameras have synchronized RGB8 images at the same
resolution. Set ``main_cam_serial`` to the camera used as the rig's reference
frame.

Start the countdown
-------------------

Open **Calibration**, select the countdown delay, then start the calibration
workflow. Use the delay to move into the camera workspace with the board.

.. optional-figure:: calib-tutorial01.svg
   :alt: Calibration controls with a countdown before image capture begins.

   The countdown leaves time to position the calibration board.

Capture board observations
--------------------------

Move the board through the shared field of view. Vary position and orientation,
including image edges and corners, while keeping the pattern visible and sharp.
Avoid motion blur and repeated captures of only the image center.

Capture settings are stored in the JSON file:

.. code-block:: json

   {
     "calibration_capture_frames": 30,
     "calibration_capture_interval_ms": 500
   }

These are fields in the complete camera settings file. A 500 ms interval means
at most two synchronized image sets per second. Use 2000 ms for at most one set
every two seconds (0.5 Hz). The minimum interval is 500 ms; capture also depends
on the availability of matching source frames and on image-writing throughput.

.. optional-figure:: calib-tutorial02.svg
   :alt: Calibration capture in progress with synchronized image-set counts.

   Move the board through different positions and orientations during capture.

Inspect coverage heatmaps
-------------------------

After capture, MCCS detects corners in the saved PNGs and creates a coverage
heatmap for each camera. Inspect both the central region and the image borders.
A pattern observed only near the center provides less evidence for lens
distortion near the periphery.

Select a thumbnail to enlarge it. If important regions are poorly covered,
improve the board motion and repeat capture before relying on the calibration.

.. optional-figure:: cam19421325.svg
   :alt: Per-camera ChArUco corner coverage heatmap with inner and outer image regions.

   Coverage shows where the captured board observations constrain calibration.

Inspect validation
------------------

After solving, MCCS validates the result against new camera images. Compare the
projected crosses with the detected corners in the validation preview and review
the reported reprojection errors. Marker colors identify the cameras.

.. optional-figure:: calib-tutorial03.svg
   :alt: Calibration validation preview with projected markers and result controls.

   Inspect projected observations and the validation report before using the result.

MCCS preserves calibration versions before publishing a validated replacement.
Capture images, timestamps, settings, heatmaps, and reports are kept in the
timestamped session under ``data/calibration``.

Quick validation and duplicate markers
--------------------------------------

To check an existing calibration, place the board in the rig and select
**Quick validation**. This uses fresh images without running another full
capture and solve sequence.

If duplicate marker IDs are reported, inspect the validation preview for the
boxed detections. Remove extra boards or markers with repeated IDs from the
scene, and check possible false detections before retrying.

.. optional-figure:: doublicate.png
   :alt: Validation preview highlighting duplicate ArUco marker detections.

   Duplicate IDs can indicate extra markers, multiple boards, or false detections.

Continue with :doc:`viewer` to inspect the camera arrangement in 3D.
