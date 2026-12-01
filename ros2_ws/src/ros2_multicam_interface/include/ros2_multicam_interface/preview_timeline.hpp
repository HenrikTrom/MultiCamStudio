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

  explicit PreviewTimeline(std::chrono::nanoseconds resumed_period = std::chrono::nanoseconds(33333334),
                           std::chrono::nanoseconds offline_timeout = std::chrono::seconds(3))
      : resumed_period_(resumed_period), offline_timeout_(offline_timeout) {}

  Sample advance(Clock::time_point now) {
    bool resumed = false;
    if (previous_) {
      const auto gap = now - *previous_;
      resumed = gap >= offline_timeout_;
      elapsed_ += resumed ? resumed_period_ : gap;
    }
    previous_ = now;
    return {std::chrono::duration_cast<std::chrono::microseconds>(elapsed_).count(),
            resumed};
  }

 private:
  std::optional<Clock::time_point> previous_;
  Clock::duration elapsed_{};
  std::chrono::nanoseconds resumed_period_;
  std::chrono::nanoseconds offline_timeout_;
};

}  // namespace mccs
