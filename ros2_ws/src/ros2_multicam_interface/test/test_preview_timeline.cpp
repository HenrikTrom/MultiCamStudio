#include "ros2_multicam_interface/preview_timeline.hpp"
#include "ros2_multicam_interface/preview_view.hpp"

#include <iostream>
#include <limits>
#include <stdexcept>

namespace {
void require(bool condition, const char* message) {
  if (!condition) throw std::runtime_error(message);
}
}  // namespace

int main() {
  using namespace std::chrono_literals;
  mccs::PreviewTimeline timeline;
  // A camera's first frame may arrive long after the application starts.
  auto now = mccs::PreviewTimeline::Clock::time_point{} + 20h;
  auto sample = timeline.advance(now);
  require(sample.timestamp_us == 0 && !sample.resumed, "First frame must start at zero");

  now += 100ms;
  sample = timeline.advance(now);
  require(sample.timestamp_us == 100000 && !sample.resumed, "Preserve 10 Hz input timing");
  now += 175ms;
  sample = timeline.advance(now);
  require(sample.timestamp_us == 275000 && !sample.resumed, "Preserve irregular active input timing");

  // Reproduce an overnight camera stop without sleeping or changing ROS time.
  now += 20h;
  sample = timeline.advance(now);
  require(sample.resumed, "Resume must request a keyframe");
  require(sample.timestamp_us > 275000 && sample.timestamp_us < 310000,
          "A 20-hour stop must advance media time by only one frame");
  const auto resumed_at = sample.timestamp_us;
  for (int i = 1; i <= 30; ++i) {
    now += 100ms;
    sample = timeline.advance(now);
    require(sample.timestamp_us == resumed_at + i * 100000 && !sample.resumed,
            "Normal timing must continue after resume without repeated corrections");
  }
  const auto before_second_stop = sample.timestamp_us;
  now += 48h;
  sample = timeline.advance(now);
  require(sample.resumed && sample.timestamp_us > before_second_stop &&
              sample.timestamp_us < before_second_stop + 35000,
          "Repeated camera stops must keep timestamps increasing and bounded");

  std::cout << "PASS: late startup, slow/irregular input, 20-hour stop, recovery, repeated stops\n";
  mccs::PreviewTimeline ten_hz(100ms);
  ten_hz.advance(now);
  auto slow_resume = ten_hz.advance(now + 20h);
  require(slow_resume.timestamp_us == 100000 && slow_resume.resumed,
          "Resume duration must match a 10 Hz stream's MP4 packet duration");
  mccs::PreviewTimeline default_timeout(100ms);
  default_timeout.advance(now);
  require(!default_timeout.advance(now + 2500ms).resumed, "Default timeout must allow gaps below three seconds");
  require(default_timeout.advance(now + 5500ms).resumed, "Three-second gaps must resume with a keyframe");
  mccs::PreviewTimeline custom_timeout(100ms, 750ms);
  custom_timeout.advance(now);
  require(!custom_timeout.advance(now + 500ms).resumed, "Respect a configured active gap");
  require(custom_timeout.advance(now + 1250ms).resumed, "Respect a configured timeout boundary");
  mccs::PreviewView view;
  auto geometry = mccs::preview_geometry(5064, 5064, view);
  require(geometry.width == 720 && geometry.height == 720 && geometry.crop_width == 5064,
          "Overview must preserve the whole square image within its pixel budget");
  geometry = mccs::preview_geometry(3840, 2160, view);
  require(geometry.width == 1280 && geometry.height == 720,
          "Landscape overviews must fit HD, never Full HD");
  view.detail = true; view.max_width = 1920; view.max_height = 1080; view.zoom = 5064. / 1080;
  geometry = mccs::preview_geometry(5064, 5064, view);
  require(geometry.crop_width == 1080 && geometry.crop_height == 1080 &&
          geometry.width == 1920 && geometry.height == 1080 && geometry.scaled_width == 1080 && geometry.scaled_height == 1080,
          "Native square detail must crop original pixels without changing aspect");
  view.x = 0; view.y = 1;
  geometry = mccs::preview_geometry(5064, 5064, view);
  require(geometry.x == 0 && geometry.y == 3984, "Panning must clamp ROI at source edges");
  view.zoom = 1;
  geometry = mccs::preview_geometry(5064, 5064, view);
  require(geometry.width == 1920 && geometry.height == 1080 && geometry.crop_width == 5064 &&
          geometry.crop_height == 5064, "Fit must keep the original square aspect");
  geometry = mccs::preview_geometry(2048, 1536, view);
  require(geometry.width == 1920 && geometry.height == 1080 && geometry.scaled_width == 1440,
          "4:3 detail must preserve 4:3 inside Full HD");
  view.zoom = 2048. / 1440;
  geometry = mccs::preview_geometry(2048, 1536, view);
  require(geometry.crop_width == 1440 && geometry.crop_height == 1080, "4:3 ROI must preserve 4:3 at native zoom");
  geometry = mccs::preview_geometry(1536, 2048, view);
  require(geometry.width == 1920 && geometry.height == 1080 && geometry.scaled_width == 810 &&
          std::abs(geometry.crop_width * 4 - geometry.crop_height * 3) <= 8,
          "Portrait output and ROI must preserve portrait aspect within even-pixel rounding");
  view.zoom = 1;
  geometry = mccs::preview_geometry(1048, 768, view);
  require(geometry.width == 1920 && geometry.height == 1080 && geometry.crop_width == 1048,
          "Small sources must also use a Full-HD detail canvas");
  for (const auto zoom : {1., 1.1, 1.25, 2096. / 1532}) {
    view.zoom = zoom;
    geometry = mccs::preview_geometry(2096, 1476, view);
    require(geometry.width == 1920 && geometry.height == 1080 && geometry.scaled_height == 1080,
            "2096x1476 detail resolution must stay Full HD at every zoom");
    require(std::abs(double(geometry.scaled_width) / geometry.scaled_height - 2096. / 1476) < .003,
            "Detail scaling must preserve the camera aspect ratio");
  }
  view.zoom = std::numeric_limits<double>::quiet_NaN();
  try { mccs::preview_geometry(5064, 5064, view); throw std::runtime_error("Accepted invalid ROI"); }
  catch (const std::invalid_argument&) {}
  std::cout << "PASS: 25 MP overview, native ROI, edge panning, fit, small images, invalid controls\n";
}
