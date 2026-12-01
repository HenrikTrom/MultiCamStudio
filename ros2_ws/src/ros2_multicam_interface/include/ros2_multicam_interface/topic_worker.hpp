#pragma once

#include <rclcpp/rclcpp.hpp>

#include <atomic>
#include <chrono>
#include <functional>
#include <stdexcept>
#include <thread>

namespace mccs {

// Give one subscription its own wait set and thread so each topic can take and
// process large DDS messages independently.
// Stop this worker before destroying its subscription or callback state.
class TopicWorker {
 public:
  explicit TopicWorker(rclcpp::Node& node)
      : group_(node.create_callback_group(rclcpp::CallbackGroupType::MutuallyExclusive, false)) {
    executor_.add_callback_group(group_, node.get_node_base_interface());
  }
  TopicWorker(const TopicWorker&) = delete;
  TopicWorker& operator=(const TopicWorker&) = delete;
  ~TopicWorker() { stop(); }

  rclcpp::SubscriptionOptions options() const {
    rclcpp::SubscriptionOptions result;
    result.callback_group = group_;
    return result;
  }

  // Start only once the node and subscription have been fully constructed.
  void start(std::function<void(const std::exception&)> on_error) {
    if (thread_.joinable()) throw std::logic_error("Topic worker already started");
    thread_ = std::thread([this, on_error = std::move(on_error)] {
      try {
        while (!stopping_.load() && rclcpp::ok()) {
          // A finite wait also covers cancellation just before spin_once starts.
          executor_.spin_once(std::chrono::milliseconds(100));
        }
      } catch (const std::exception& error) {
        on_error(error);
      }
    });
  }

  void stop() {
    stopping_.store(true);
    executor_.cancel();
    if (thread_.joinable()) thread_.join();
  }

 private:
  rclcpp::CallbackGroup::SharedPtr group_;
  rclcpp::executors::SingleThreadedExecutor executor_;
  std::atomic<bool> stopping_{false};
  std::thread thread_;
};

}  // namespace mccs
