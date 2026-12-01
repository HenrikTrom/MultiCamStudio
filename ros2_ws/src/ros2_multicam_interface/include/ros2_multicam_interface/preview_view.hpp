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
  const double fit = std::min({1., double(view.max_width) / width, double(view.max_height) / height});
  // Both axes use one scale: HD/Full HD are bounds, not a forced 16:9 shape.
  const int out_w = even(width * fit);
  const int out_h = even(height * fit);
  const double crop_scale = view.detail ? std::max(fit, 1. / view.zoom) : 1.;
  const int crop_w = even(width * crop_scale);
  const int crop_h = even(height * crop_scale);
  const int x = std::clamp(static_cast<int>(std::clamp(view.x, 0., 1.) * width - crop_w / 2.), 0, width - crop_w) & ~1;
  const int y = std::clamp(static_cast<int>(std::clamp(view.y, 0., 1.) * height - crop_h / 2.), 0, height - crop_h) & ~1;
  return {x, y, crop_w, crop_h, out_w, out_h, out_w, out_h};
}

}  // namespace mccs
