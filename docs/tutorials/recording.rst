Record frames and ROS bags
==========================

`Open the Record workspace <../../?tab=record>`_. Recording controls require a live
installation and are disabled in the demo.

Record selected ROS topics
--------------------------

#. Open **Record** and choose a destination inside the application's data mount.
#. Select the topics to record. Configured camera topics are selected by default;
   other discovered ROS topics can also be included.
#. Select **Start ROS bag** and monitor recording progress.
#. Select **Stop recording** and wait for finalization before using the bag.

.. optional-figure:: recording-tutorial.svg
   :alt: Record tab with selected ROS topics, recording controls, and frame capture.

   Record source messages as an MCAP ROS bag or save a synchronized PNG frame set.

The output directory under ``data/recordings`` contains the MCAP file,
``metadata.yaml``, and ``session.json``. Messages retain their source payloads and
header timestamps; preview downscaling, zoom, and frequency caps do not change
the recorded images.

Save a synchronized frame set
-----------------------------

Select **Record frame** to save one lossless, full-resolution PNG per configured
camera. This uses the configured camera list independently of the ROS bag topic
checkboxes and can run while a bag is recording.

All configured cameras must be delivering valid synchronized images. MCCS matches
their acquisition timestamps within ``RECORD_SYNC_TOLERANCE_MS``. It writes the
images, ``frame_timestamps.jsonl``, and ``session.json`` into a separate
``frame_<timestamp>`` directory.

Check the saved session
-----------------------

Review the session manifest and timestamps before using data in a reconstruction
or robotics pipeline. Keep the calibration and settings that apply to the camera
arrangement used for the recording.
