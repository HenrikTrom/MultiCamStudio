#include "ros2_multicam_interface/image_subscription.hpp"
#include <iostream>
#include <thread>
using namespace std::chrono_literals;
int main() {
  rclcpp::init(0, nullptr);
  try {
    auto node = std::make_shared<rclcpp::Node>("image_subscription_test");
    std::atomic<int> received{0};
    mccs::ImageSubscription input(*node, "/image_qos_test", [&](auto) { ++received; });
    input.start([](const std::exception& e) { std::cerr << e.what() << '\n'; });
    auto wait = [&](const char* policy, auto& publisher) {
      auto deadline = std::chrono::steady_clock::now() + 5s;
      const auto before = received.load();
      while (std::string(input.reliability_name()) != policy || received.load() <= before) {
        publisher->publish(sensor_msgs::msg::Image{});
        if (std::chrono::steady_clock::now() > deadline) throw std::runtime_error("Image QoS did not follow offered reliability");
        std::this_thread::sleep_for(20ms);
      }
    };
    auto reliable = node->create_publisher<sensor_msgs::msg::Image>("/image_qos_test", rclcpp::QoS(2).reliable());
    wait("reliable", reliable);
    auto best = node->create_publisher<sensor_msgs::msg::Image>("/image_qos_test", rclcpp::SensorDataQoS());
    wait("best_effort", best);
    best.reset();
    wait("reliable", reliable);
    input.stop();
    std::cout << "PASS: late reliable publishers, mixed best-effort offers, reliability recovery\n";
  } catch (const std::exception& e) { std::cerr << e.what() << '\n'; rclcpp::shutdown(); return 1; }
  rclcpp::shutdown();
}
