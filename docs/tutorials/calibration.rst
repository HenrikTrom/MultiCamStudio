Calibrate and validate
======================

`Open the Calibration workspace <../../?tab=calibration>`_. The public demo shows
an example result; running calibration requires a live installation.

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

Inspect recording live
----------------------

Both **Multi Camera Calibration** and **Single Camera Calibration** open on
**Live views**. The multi-camera view uses a compact three-column grid; the
single-camera view follows the image topic selected in its compact dropdown
above the preview. **Hand-Eye Calibration** also provides a one-topic live view.
**Stereo Camera Calibration** has independent **Left camera image topic** and
**Right camera image topic** dropdowns and side-by-side previews. These menus
list configured and discovered ``sensor_msgs/msg/Image`` topics, remember choices
per tab, and work even when other cameras are offline. Stereo selections must
be distinct. Both preview tabs support enlargement while their calibration
workflows remain under construction.

Previews are bounded by
480 × 360 pixels and updated at up to 2.5 Hz, independently of PNG capture and
without a video encoder. The tiles crop the image to their viewport; calibration
images retain their full source resolution.

Select **Enlarge all camera views** to inspect the entire tiled view together.
Escape or the close button returns to the compact view. **Heatmap overlay**
superimposes accumulated corner coverage on each live image. **Heatmaps** shows
coverage alone. Coverage counts detections from the PNGs actually recorded,
not extra preview frames, and resets for each recording. The analysed-image
count may trail capture while detections are processed. **Guide** switches to
the tab's animation without leaving the recording monitor.

After the countdown, the same position in the stage strip shows a recording
progress bar and captured/target counts. The action is named
**Record and Calibrate** in both tabs. The navigation also includes
**Hand-Eye Calibration** and the **Robot-Camera Calibration** placeholder.

Configure separate GIF guides
~~~~~~~~~~~~~~~~~~~~~~~~~~~~~

The two implemented calibration tabs can use separate guide GIFs. Put them in
the mounted ``cfg`` directory and set these optional ``.env`` values, using
paths inside the container:

.. code-block:: ini

   MULTI_CAMERA_CALIBRATION_GUIDE_GIF=/home/docker/workspace/cfg/multi.gif
   SINGLE_CAMERA_CALIBRATION_GUIDE_GIF=/home/docker/workspace/cfg/single.gif

An unset value uses the bundled guide. Recreate the service after changing
these settings. The live grid remains the default; **Guide** selects the
corresponding tab's GIF.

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

Understand recorder discards
~~~~~~~~~~~~~~~~~~~~~~~~~~~~

``session.json`` keeps ``dropped_frames`` for compatibility. It counts local
recorder discards and does not measure camera clock synchronization or network
packet loss. ``frame_discard_reasons`` separates unmatched timestamps, discards
before the first capture, queue overflow, and duplicate timestamps. The
before-first-capture count is a subset of unmatched timestamps, not an extra
category to add. ``capture_interval_skipped_frames`` counts complete matched
sets intentionally skipped to enforce capture spacing. ``unused_buffered_frames``
counts buffered images left after the requested capture completes.

Use ``max_skew_ns`` and each saved set's ``skew_ns`` in
``frame_timestamps.jsonl`` to inspect actual capture synchronization. Zero means
the saved camera images have identical header timestamps, even if some input
images were discarded while finding complete sets.
If ``frames`` is zero, ``max_skew_ns=0`` describes no saved sets and does not
prove synchronization. ``closest_match_skew_ns`` and
``closest_candidate_timestamps_ns`` describe the closest complete candidate
observed during the attempt, or remain null/empty if none was observed.
``last_source_timestamps_ns`` and ``subscription_reliability`` help distinguish
missing delivery from incompatible header timestamps.

The recorder matches offered ROS reliability automatically. If bounded history
fills before all cameras deliver a matching exposure, it reserves a future
exposure and holds one candidate per camera. This accommodates delivery lag
without changing source timestamps or increasing the synchronization tolerance.
Configured calibration previews share the streamer's image subscriptions.

Inspect validation
------------------

**Validate after calibration** is enabled by default. Uncheck it before recording
when the board cannot be visible to every camera at once. The browser remembers
the option. A successful solve then marks validation as **skipped** and updates
**3D view** and **Copy calibration** to the computed result. This result remains
available after restarting MCCS. **Quick validation** still performs the live
check whenever the board can be seen by every camera.

When validation is enabled, MCCS checks the result against new camera images. Compare the
projected crosses with the detected corners in the validation preview and review
the reported reprojection errors. Each camera tile shows board poses estimated
from all cameras; cross colors identify the source camera in the legend. Click
a tile in the compact grid to open that camera's image at up to 1920 × 1080,
then use the zoom, actual-size, or fit controls to inspect corners. Use the
left mouse button to drag the zoomed image and inspect regions outside the
viewport. Use the left/right arrows or Left/Right keys to cycle through cameras. Escape closes
the viewer. Preview thumbnails are bounded by 320 × 180.
The reported error uses triangulated corners in original image pixels.
For older saved mosaics, run Quick validation to generate individual HD views.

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

Validation captures its new synchronized PNG set using the same native recorder
as **Record frame** and calibration capture. Inputs and timestamps are retained
under the attempt's ``validation/capture/`` directory. If solving finished but
validation acquisition failed before any calibration was published,
**Quick validation** can retry that solved candidate without recording the
calibration sequence again. The candidate becomes available to Copy calibration,
the 3D view, and ROS publishers only after validation passes. Retries remain
available after restarting the service.

If duplicate marker IDs are reported, inspect the validation preview for the
boxed detections. Remove extra boards or markers with repeated IDs from the
scene, and check possible false detections before retrying.

.. optional-figure:: doublicate.png
   :alt: Validation preview highlighting duplicate ArUco marker detections.

   Duplicate IDs can indicate extra markers, multiple boards, or false detections.

Continue with :doc:`viewer` to inspect the camera arrangement in 3D.

Calibrate one camera
--------------------

`Open Single Camera Calibration <../../?tab=single-camera-calibration>`_ and
choose **Camera image topic** from the dropdown. It lists configured and
discovered ``sensor_msgs/msg/Image`` topics using the same discovery as Record.
Only the selected camera needs to deliver images; other cameras may be offline.

Choose **Distortion model**: Brown–Conrady (``plumb_bob``, 5 coefficients),
rational polynomial (8 coefficients), or fisheye/equidistant (4 coefficients).
The solver uses the selected model for both fitting and reprojection.
Set **Capture delay (seconds)** and select **Record and Calibrate**. The browser
remembers the selected topic, model, and delay. Set the delay to 0 for immediate capture,
or use **Cancel calibration** to stop either the countdown or capture.
Move the same ChArUco board across the image at different angles. The frame count
and spacing use ``calibration_capture_frames`` and
``calibration_capture_interval_ms``, with defaults of 30 frames and 500 ms.
The camera must publish RGB8 images with increasing, nonzero header timestamps.

The tab shows capture progress, an expandable corner coverage heatmap, RMS,
mean, and maximum reprojection errors on the captured board observations, and a
console containing capture and solver errors. At least three frames must contain six non-collinear
ChArUco corners. Use varied board positions and angles to constrain the lens fit.

Each attempt saves its original lossless PNGs, timestamps, settings, heatmap,
``intrinsic-report.json``, and outcome in
``data/single-camera-calibration/<timestamp>/``. Successful output is
``Calibration<width>x<height>.json`` with the existing ``CAMERAS`` array and
``SerialNumber``, ``ID``, ``Intrinsic``, and ``Distortion`` fields. ``Intrinsic``
contains nine row-major values; ``Distortion`` contains the selected model's
coefficients, identified by the camera's ``distortion_model`` field. The JSON's
``reprojection_error`` object and ``intrinsic-report.json`` contain aggregate
errors and an ``image_errors`` entry for every recorded image. Aggregate RMS
and mean errors weight all detected corners equally across evaluated frames.
**Per-image errors** shows each image's RMS, mean, maximum, and detected corner
count. Images without sufficient non-collinear corners have an explicit skipped
status and reason, with no error value; the summary gives evaluated/total and
skipped image counts. These errors measure the fit on the calibration images,
so inspect coverage and per-image errors when assessing the distortion model.
The single-camera output omits ``Extrinsic``.
Configured topics keep their camera serial; other discovered image topics use a
stable ``topic_<hash>`` ID, with the original topic saved in ``settings.json``
and ``capture/session.json``.

**Copy calibration** copies the last successful single-camera JSON. The
``data/single-camera-calibration/latest.json`` index keeps that result available
after restart. Failed or cancelled attempts preserve it. Single-camera sessions
and results are separate from the multi-camera calibration and ROS publishers.
The reported single-camera error measures the captured observations; the
multi-camera tab's live validation and 3D view apply to rig calibration.

Publish camera transforms in ROS 2
----------------------------------

Set the following flag in ``.env`` to start a ROS transform publisher with the
container:

.. code-block:: ini

   PUBLISH_CALIBRATION_TF=true
   CALIBRATION_TF_TRANSLATION_SCALE=0.001
   CALIBRATION_TF_FRAME_PREFIX=camera_
   CALIBRATION_TF_RATE_HZ=10

Rebuild after installing this feature, then recreate the container after changing
these settings:

.. code-block:: sh

   docker compose up -d --build --force-recreate

The feature is disabled by default. When enabled, MCCS starts
``mccs_calibration_tf`` using the latest published calibration. Camera acquisition
does not have to be running. If no validated calibration is available, no
transform publisher starts; completing a successful calibration starts it.

Lifecycle and validation
~~~~~~~~~~~~~~~~~~~~~~~~

After every successful full calibration, MCCS stops the old publisher and
launches a new node using the newly validated calibration file. A successful
quick validation also restarts the publisher with the validated result.

If quick validation fails, including a failure to obtain images or a cancelled
quick validation, MCCS stops the node. It records this block in
``data/calibration/latest.json``, so restarting the container does not resume
publishing transforms that failed validation. A subsequent successful full
calibration or quick validation clears the block and starts a fresh publisher.
The saved calibration files are retained for inspection.

A failed full calibration does not publish its candidate. An existing publisher
continues using the previous validated calibration unless quick validation has
blocked publication. Disabling the flag or stopping the container stops the
publisher.

Frames, direction, and units
~~~~~~~~~~~~~~~~~~~~~~~~~~~~

Transforms are published on ``/tf`` at 10 Hz by default, using the configured
``ROS_DOMAIN_ID`` and middleware. The main camera's optical frame is the parent;
each other configured camera has a child optical frame. For example:

.. code-block:: text

   camera_19037266_optical_frame
     camera_19246521_optical_frame
     camera_20174578_optical_frame

These are optical coordinates: x points right, y down, and z forward. No
transform is published from the main camera to itself. The publisher converts the
saved world-to-camera extrinsics into child-to-main-camera poses, including when
the main camera's saved pose is not the identity matrix.

ROS translations are in metres. Calibration translations use the same physical
unit as ``charuco_params_square_size``. Set the scale to **0.001 for millimetres**,
**0.01 for centimetres**, or **1 for metres**. The default assumes the board
dimensions were entered in millimetres; check this against your board settings.
Changing the scale does not modify the calibration JSON.

``CALIBRATION_TF_FRAME_PREFIX`` changes the frame-name prefix and must begin with
a letter, followed by letters, digits, or underscores. Use distinct frame names
if another publisher already owns those camera frames.
``CALIBRATION_TF_RATE_HZ`` accepts rates from 0.1 to 100 Hz.

The node sends regularly timestamped transforms rather than static transforms.
Stopping it stops new messages; it cannot erase transforms already cached in
other ROS nodes. Consumers that need validation freshness should request a
transform at the current time or check its timestamp, rather than accepting an
arbitrarily old latest value.

Inspect publication
~~~~~~~~~~~~~~~~~~~

In a ROS 2 shell using the same domain and discovery settings, inspect a message:

.. code-block:: sh

   ros2 topic echo /tf --once

Publisher startup, replacement, and errors appear in the calibration logs and
``docker compose logs``. The calibration status API also exposes a ``transforms``
object with the enable flag, running state, calibration path, process ID, and
last publisher error. A publisher error leaves the web application available.

The installed node can also be started manually with
``ros2 run ros2_multicam_interface publish_calibration_tf.py``. Without an explicit
``--calibration-file``, it uses the latest-calibration index and respects its
failed-validation block. Use ``--help`` for settings-file, unit-scale, frame-prefix,
and publication-rate arguments.

Publish camera intrinsics and distortion
----------------------------------------

Enable the independent ``mccs_calibration_camera_info`` node in ``.env``:

.. code-block:: ini

   PUBLISH_CALIBRATION_CAMERA_INFO=true
   CALIBRATION_CAMERA_INFO_TOPIC_BASE=/mccs/calibration/info
   CALIBRATION_CAMERA_INFO_RATE_HZ=10

After rebuilding/recreating the container, each configured camera publishes a
standard ``sensor_msgs/msg/CameraInfo`` message on
``<base>/camera_<serial>``; for example,
``/mccs/calibration/info/camera_19037266``. The ``camera_`` token makes numeric
serial numbers valid ROS topic names. Changing the base keeps these topics
separate from camera vendors' own camera-info topics.

Messages contain the original calibration width/height, intrinsic matrix ``K``,
distortion coefficients ``D`` and model, identity rectification ``R``, and
monocular projection ``P = [K | 0]``. The current solver's five coefficients use
``plumb_bob``; eight coefficients support ``rational_polynomial``. Four-coefficient
``equidistant`` data requires an explicit ``distortion_model`` in the calibration.
No stereo rectification is inferred from extrinsics. Binning and ROI remain at
their full-resolution defaults; preview resizing and zoom do not change these
parameters.

Frame IDs use ``CALIBRATION_TF_FRAME_PREFIX`` just like TF, even if TF publishing
is disabled. Timestamps identify publication time, not the acquisition time of a
particular image. Consumers requiring image-synchronized camera info need to
pair the calibration with their image publisher's acquisition timestamps.

This flag defaults to ``false`` and is independent of ``PUBLISH_CALIBRATION_TF``.
The node starts with the latest validated calibration, restarts after successful
calibration or quick validation, and stops after failed quick validation. Both
publishers share the persistent validation block, so a restart cannot resume
either one until validation succeeds. Logs and the status API's ``cameraInfo``
object report publisher state and errors. The installed executable is
``ros2 run ros2_multicam_interface publish_calibration_camera_info.py``.
