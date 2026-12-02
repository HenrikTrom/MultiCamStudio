Inspect and focus cameras
=========================

`Open the Streamer workspace <../../?tab=camera>`_.

Start image acquisition
-----------------------

Open **Streamer** and select **Start stream** if your camera interface provides
the acquisition-control service. Otherwise start the publishers directly.
Check that every configured camera is online and that its input rate matches
your intended acquisition rate.

Each tile shows the camera identifier, topic, original image dimensions, input
frequency, and preview frequency. The preview rate is capped independently of
the publisher rate; reducing it lowers preview work without reducing the
recorded camera data rate.

.. optional-figure:: StreamerTutorial.svg
   :alt: Streamer controls for camera inspection, focus peaking, and RGB histograms.

   Use image previews, focus peaking, and histograms while adjusting the cameras.

Adjust exposure and aperture
----------------------------

Inspect the RGB and luminance histograms while changing the camera settings or
lens aperture. Avoid unwanted clipping at the dark and bright ends of the
distribution. Consider the lighting and subject used in the actual experiment.
Histogram samples come from resized preview images, not the original camera
buffers.

Camera exposure, gain, white balance, and trigger configuration belong to the
camera publisher or its manufacturer tools.

Focus with the expanded preview
-------------------------------

Enable focus peaking to highlight image edges, then click a camera tile to open
its detail view. Use **Fit**, **1:1**, the zoom slider, and dragging to inspect
the scene. Adjust the physical lens until the relevant subject is sharp.

The detail stream keeps a 1920 × 1080 canvas at every zoom level. Letterboxing
preserves the source aspect ratio. Fit includes the full image; zoom selects
a crop from the original camera pixels. Press Escape to return to the grid.

For portable-device access while focusing, follow
:doc:`../installation`.

Set preview limits
------------------

Use these ``.env`` settings to balance responsiveness and workstation load:

.. code-block:: ini

   STREAMER_PREVIEW_FPS=10
   STREAMER_DETAIL_FPS=20
   STREAMER_TIMEOUT_SEC=3

The first two settings accept 1–30 Hz. The timeout controls when missing images
are treated as inactive and stale histograms are cleared. Recreate the container
after editing the file.
