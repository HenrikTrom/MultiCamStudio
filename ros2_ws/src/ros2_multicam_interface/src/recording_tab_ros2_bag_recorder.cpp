#include "ros2_multicam_interface/topic_worker.hpp"

#include <rosbag2_cpp/writer.hpp>
#include <rosbag2_storage/qos.hpp>
#include <rmw/rmw.h>

#include <atomic>
#include <chrono>
#include <csignal>
#include <iostream>
#include <map>
#include <mutex>
#include <set>
#include <string>
#include <vector>

namespace {
std::atomic<bool> stopping{false};
void stop_signal(int) { stopping.store(true); }

class BagRecorder : public rclcpp::Node {
 public:
  BagRecorder(const std::string& output, std::vector<std::string> topics)
      : Node("mccs_bag_recorder"), topics_(std::move(topics)) {
    rosbag2_storage::StorageOptions storage;
    storage.uri = output;
    storage.storage_id = "mcap";
    // Keep rosbag2's asynchronous double-buffered disk writer. Topic callbacks
    // enqueue serialized messages; they never convert full-resolution pixels.
    storage.max_cache_size = 100 * 1024 * 1024;
    writer_.open(storage);
  }

  ~BagRecorder() override { stop_workers(); }

  void discover() {
    const auto available = get_topic_names_and_types();
    for (const auto& topic : topics_) {
      if (inputs_.count(topic)) continue;
      const auto found = available.find(topic);
      const auto endpoints = get_publishers_info_by_topic(topic);
      if (found == available.end() || endpoints.empty()) continue;
      if (found->second.size() != 1)
        throw std::runtime_error("Multiple message types on selected topic " + topic);
      const auto& type = found->second.front();
      rosbag2_storage::TopicMetadata metadata;
      metadata.name = topic;
      metadata.type = type;
      metadata.serialization_format = rmw_get_serialization_format();
      for (const auto& endpoint : endpoints) metadata.offered_qos_profiles.push_back(endpoint.qos_profile());
      {
        std::lock_guard<std::mutex> lock(writer_mutex_);
        writer_.create_topic(metadata);
      }
      auto input = std::make_unique<Input>();
      input->worker = std::make_unique<mccs::TopicWorker>(*this);
      const auto qos = rosbag2_storage::Rosbag2QoS::adapt_request_to_offers(topic, endpoints);
      input->subscription = create_generic_subscription(topic, type, qos,
          [this, topic, type](std::shared_ptr<rclcpp::SerializedMessage> message,
                              const rclcpp::MessageInfo& info) {
            const auto received = now().nanoseconds();
            const auto sent = info.get_rmw_message_info().source_timestamp;
            // Serialize only access to the shared bag/cache, after each topic's
            // independent executor has taken its message from DDS.
            std::lock_guard<std::mutex> lock(writer_mutex_);
            writer_.write(std::move(message), topic, type, received, sent);
          }, input->worker->options());
      auto& retained = inputs_[topic] = std::move(input);
      retained->worker->start([this](const std::exception& error) {
        std::lock_guard<std::mutex> lock(error_mutex_);
        if (error_.empty()) error_ = error.what();
        stopping.store(true);
      });
      RCLCPP_INFO(get_logger(), "Recording %s on a dedicated topic thread", topic.c_str());
    }
  }

  void finish() {
    stop_workers();
    writer_.close();  // Flush the cache and metadata after the last callback.
    std::lock_guard<std::mutex> lock(error_mutex_);
    if (!error_.empty()) throw std::runtime_error(error_);
  }

 private:
  struct Input {
    rclcpp::GenericSubscription::SharedPtr subscription;
    std::unique_ptr<mccs::TopicWorker> worker;
  };
  void stop_workers() {
    for (auto& entry : inputs_) entry.second->worker->stop();
  }
  std::vector<std::string> topics_;
  rosbag2_cpp::Writer writer_;
  std::mutex writer_mutex_, error_mutex_;
  std::string error_;
  std::map<std::string, std::unique_ptr<Input>> inputs_;
};
}  // namespace

int main(int argc, char** argv) {
  if (argc == 2 && std::string(argv[1]) == "--help") {
    std::cout << "Usage: recording_tab_ros2_bag_recorder OUTPUT TOPIC [TOPIC ...]\n"
                 "One ROS receiver thread per selected topic; one MCAP bag.\n";
    return 0;
  }
  std::signal(SIGINT, stop_signal);
  std::signal(SIGTERM, stop_signal);
  int result = 0;
  try {
    if (argc < 3) throw std::runtime_error("Output directory and selected topics are required");
    std::set<std::string> unique(argv + 2, argv + argc);
    rclcpp::init(0, nullptr, rclcpp::InitOptions(), rclcpp::SignalHandlerOptions::None);
    auto node = std::make_shared<BagRecorder>(argv[1], std::vector<std::string>(unique.begin(), unique.end()));
    while (!stopping.load()) {
      node->discover();  // Also subscribe to selected topics whose publishers start late.
      std::this_thread::sleep_for(std::chrono::milliseconds(100));
    }
    node->finish();
  } catch (const std::exception& error) {
    std::cerr << "ROS bag recording failed: " << error.what() << '\n';
    result = 1;
  }
  rclcpp::shutdown();
  return result;
}
