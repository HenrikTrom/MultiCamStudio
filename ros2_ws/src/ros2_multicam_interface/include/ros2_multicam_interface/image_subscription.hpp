#pragma once

#include "ros2_multicam_interface/topic_worker.hpp"
#include <sensor_msgs/msg/image.hpp>
#include <algorithm>
#include <atomic>
#include <cstdlib>
#include <string>

namespace mccs {
// Match offered reliability, including publishers which appear after startup.
// A best-effort reader cannot request retransmission of missing image fragments.
class ImageSubscription {
 public:
  using Image = sensor_msgs::msg::Image;
  ImageSubscription(rclcpp::Node& node, std::string topic,
                    std::function<void(Image::ConstSharedPtr)> callback, std::size_t depth = 1)
      : node_(node), topic_(std::move(topic)), callback_(std::move(callback)), depth_(depth), worker_(node) {
    const auto* policy = std::getenv("ROS_IMAGE_RELIABILITY");
    policy_ = policy && *policy ? policy : "auto";
    if (policy_ != "auto" && policy_ != "reliable" && policy_ != "best_effort")
      throw std::invalid_argument("ROS_IMAGE_RELIABILITY must be auto, reliable or best_effort");
    refresh();
    if (policy_ == "auto") timer_ = node_.create_wall_timer(std::chrono::milliseconds(500),
        [this] { refresh(); }, worker_.options().callback_group);
  }
  ~ImageSubscription() { stop(); }
  void start(std::function<void(const std::exception&)> error) { worker_.start(std::move(error)); }
  void stop() { worker_.stop(); timer_.reset(); subscription_.reset(); }
  const char* reliability_name() const { return reliable_.load() ? "reliable" : "best_effort"; }
 private:
  void refresh() {
    bool reliable = policy_ == "reliable";
    if (policy_ == "auto") {
      const auto offers = node_.get_publishers_info_by_topic(topic_);
      // Wait for discovery before creating the first reader. Starting best
      // effort while discovery is incomplete can receive fragmented images and
      // immediately replace an active reader with a different reliability.
      // Keep an existing reader across a publisher's temporary disappearance.
      if (offers.empty()) return;
      // Mixed offers need best-effort for compatibility with every publisher.
      reliable = std::all_of(offers.begin(), offers.end(), [](const auto& offer) {
        return offer.qos_profile().reliability() == rclcpp::ReliabilityPolicy::Reliable;
      });
    }
    if (subscription_ && reliable == reliable_.load()) return;
    auto qos = rclcpp::SensorDataQoS().keep_last(depth_);
    if (reliable) qos.reliable();
    // Replace inside the exclusive group, without overlapping readers for this
    // input. No image callback is running here.
    subscription_.reset();
    subscription_ = node_.create_subscription<Image>(topic_, qos, callback_, worker_.options());
    reliable_.store(reliable);
  }
  rclcpp::Node& node_;
  std::string topic_, policy_;
  std::function<void(Image::ConstSharedPtr)> callback_;
  std::size_t depth_;
  std::atomic<bool> reliable_{false};
  TopicWorker worker_;
  rclcpp::Subscription<Image>::SharedPtr subscription_;
  rclcpp::TimerBase::SharedPtr timer_;
};
}  // namespace mccs
