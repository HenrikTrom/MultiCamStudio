"""Shared board definition for calibration diagnostics and ROS validation."""
import cv2


def create_detector(settings):
    dictionary = cv2.aruco.getPredefinedDictionary(settings["charuco_params_dict"])
    square = settings["charuco_params_square_size"]
    board = cv2.aruco.CharucoBoard(
        (settings["pattern_size_first"], settings["pattern_size_second"]),
        square, square * settings["charuco_params_marker_to_square_ratio"], dictionary)
    board.setLegacyPattern(True)  # Match the native multi-camera calibrator.
    parameters = cv2.aruco.DetectorParameters()
    parameters.markerBorderBits = settings["charuco_params_marker_border_pixel"]
    return cv2.aruco.CharucoDetector(board, detectorParams=parameters)
