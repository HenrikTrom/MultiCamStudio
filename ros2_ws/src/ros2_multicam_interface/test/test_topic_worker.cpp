#include "ros2_multicam_interface/topic_worker.hpp"
#include <sensor_msgs/msg/image.hpp>

#include <condition_variable>
#include <future>
#include <iostream>
#include <mutex>
#include <stdexcept>

using namespace std::chrono_literals;
using Image = sensor_msgs::msg::Image;

void require(bool condition, const char* message) {
  if (!condition) throw std::runtime_error(message);
}

int main() {
  rclcpp::init(0, nullptr);
  int result = 0;
  try {
    auto node = std::make_shared<rclcpp::Node>("topic_worker_test",
        rclcpp::NodeOptions().use_intra_process_comms(true));
    std::mutex mutex;
    std::condition_variable condition;
    bool release = false;
    std::promise<std::thread::id> first_entered, second_entered, second_again;
    std::promise<std::string> callback_error;
    auto first = first_entered.get_future();
    auto second = second_entered.get_future();
    auto again = second_again.get_future();
    auto error = callback_error.get_future();
    int calls = 0;
    auto first_worker = std::make_unique<mccs::TopicWorker>(*node);
    auto second_worker = std::make_unique<mccs::TopicWorker>(*node);
    auto first_sub = node->create_subscription<Image>("/worker_test/blocked", 1,
        [&](Image::ConstSharedPtr) {
          first_entered.set_value(std::this_thread::get_id());
          std::unique_lock<std::mutex> lock(mutex);
          condition.wait(lock, [&] { return release; });
        }, first_worker->options());
    auto second_sub = node->create_subscription<Image>("/worker_test/independent", 1,
        [&](Image::ConstSharedPtr) {
          if (++calls == 1) second_entered.set_value(std::this_thread::get_id());
          else if (calls == 2) second_again.set_value(std::this_thread::get_id());
          else throw std::runtime_error("intentional callback failure");
        }, second_worker->options());
    auto first_pub = node->create_publisher<Image>("/worker_test/blocked", 1);
    auto second_pub = node->create_publisher<Image>("/worker_test/independent", 1);
    first_worker->start([&](const std::exception& e) { callback_error.set_value(e.what()); });
    second_worker->start([&](const std::exception& e) { callback_error.set_value(e.what()); });
    first_pub->publish(Image{});
    const bool blocked = first.wait_for(5s) == std::future_status::ready;
    second_pub->publish(Image{});
    const bool independent = second.wait_for(5s) == std::future_status::ready;
    second_pub->publish(Image{});
    const bool repeated = again.wait_for(5s) == std::future_status::ready;
    // Always release the blocked callback before asserting or destroying workers.
    { std::lock_guard<std::mutex> lock(mutex); release = true; }
    condition.notify_all();
    first_worker->stop();
    require(blocked && independent && repeated, "A blocked topic stalled another topic");
    const auto first_id = first.get(), second_id = second.get();
    require(first_id != second_id, "Topics shared a processing thread");
    require(second_id == again.get(), "A topic changed processing threads");
    second_pub->publish(Image{});
    require(error.wait_for(5s) == std::future_status::ready, "Callback failure was not reported");
    require(error.get() == "intentional callback failure", "Wrong callback error");
    second_worker->stop();
    // Cover cancellation before the new thread first enters spin, with no input.
    for (int i = 0; i < 50; ++i) {
      mccs::TopicWorker idle(*node);
      idle.start([](const std::exception&) {});
      idle.stop();
    }
    std::cout << "PASS: independent topic threads, stable thread identity, callback errors, idle shutdown\n";
  } catch (const std::exception& error) {
    std::cerr << error.what() << '\n';
    result = 1;
  }
  rclcpp::shutdown();
  return result;
}
