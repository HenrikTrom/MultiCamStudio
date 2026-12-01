#pragma once

#include <chrono>
#include <cstdint>
#include <optional>

namespace mccs {

// Media time follows active input, excluding offline periods. Keeping the same
// increasing timeline lets existing MP4/browser sessions survive camera restarts.
class PreviewTimeline {
 public:
  using Clock = std::chrono::steady_clock;
  struct Sample {
    std::int64_t timestamp_us;
    bool resumed;
  };

  Sample advance(Clock::time_point now) {
    bool resumed = false;
    if (previous_) {
      const auto gap = now - *previous_;
      resumed = gap > std::chrono::seconds(2);
      elapsed_ += resumed ? std::chrono::nanoseconds(33333334) : gap;
    }
    previous_ = now;
    return {std::chrono::duration_cast<std::chrono::microseconds>(elapsed_).count(),
            resumed};
  }

 private:
  std::optional<Clock::time_point> previous_;
  Clock::duration elapsed_{};
};

}  // namespace mccs
