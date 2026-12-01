#include "ros2_multicam_interface/preview_timeline.hpp"

#include <iostream>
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
}
