Inspect the 3D camera arrangement
=================================

`Open the Calibration workspace <../../?tab=calibration>`_, then select **3D view**
to inspect a calibration result. The public demo includes a saved example.

Open a calibration result
-------------------------

After calibration or quick validation, open the 3D view from the result controls.
Inspect the camera positions and orientations and compare them with the physical
rig. Use the camera-reference controls to change the reference view.

.. optional-figure:: 3D-viewer.svg
   :alt: Interactive 3D view of calibrated cameras and their relative poses.

   Inspect the camera arrangement and reference frame in the 3D viewer.

Check the geometry
------------------

Rotate and pan the scene and zoom to inspect camera relationships. Look for an
unexpected camera orientation, implausible spacing, or an identifier assigned to
the wrong physical camera.

The 3D view complements image-based validation. A plausible camera arrangement
alone does not establish reprojection accuracy. Return to :doc:`calibration`
and review the fresh-image validation report as well.
