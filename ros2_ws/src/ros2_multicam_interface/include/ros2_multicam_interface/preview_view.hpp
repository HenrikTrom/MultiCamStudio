#pragma once

#include <algorithm>
#include <cmath>
#include <stdexcept>

namespace mccs {

struct PreviewView {
  bool detail = false;
  double x = .5, y = .5, zoom = 1;
  int max_width = 1280, max_height = 720;
};

struct PreviewGeometry {
  int x, y, crop_width, crop_height;
  int width, height, scaled_width, scaled_height;
};

inline PreviewGeometry preview_geometry(int width, int height, const PreviewView& view) {
  if (width < 2 || height < 2 || !std::isfinite(view.x) || !std::isfinite(view.y) ||
      !std::isfinite(view.zoom) || view.zoom < 1 || view.zoom > 64)
    throw std::invalid_argument("Invalid preview dimensions or ROI");
  const auto even = [](double value) { return std::max(2, static_cast<int>(value) & ~1); };
  const double fit = std::min(double(view.detail ? 1920 : view.max_width) / width,
                              double(view.detail ? 1080 : view.max_height) / height);
  // Detail sessions always encode a Full-HD canvas. Preserve the source aspect
  // inside it, including Fit, intermediate zooms and small source images.
  const int out_w = view.detail ? 1920 : even(width * std::min(1., fit));
  const int out_h = view.detail ? 1080 : even(height * std::min(1., fit));
  const double crop_scale = view.detail ? std::max(std::min(1., fit), 1. / view.zoom) : 1.;
  const int crop_w = even(width * crop_scale);
  const int crop_h = even(height * crop_scale);
  const int x = std::clamp(static_cast<int>(std::clamp(view.x, 0., 1.) * width - crop_w / 2.), 0, width - crop_w) & ~1;
  const int y = std::clamp(static_cast<int>(std::clamp(view.y, 0., 1.) * height - crop_h / 2.), 0, height - crop_h) & ~1;
  const double scale = std::min(double(out_w) / crop_w, double(out_h) / crop_h);
  return {x, y, crop_w, crop_h, out_w, out_h, even(crop_w * scale), even(crop_h * scale)};
}

}  // namespace mccs
