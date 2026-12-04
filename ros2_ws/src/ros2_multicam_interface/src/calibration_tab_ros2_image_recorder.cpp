#include "ros2_multicam_interface/synchronized_recorder.hpp"
#include "ros2_multicam_interface/image_subscription.hpp"
#include <opencv2/imgcodecs.hpp>
#include <opencv2/imgproc.hpp>
#include <iomanip>
#include <sstream>
#include <stdexcept>

#include <rclcpp/rclcpp.hpp>
#include <sensor_msgs/msg/image.hpp>
#include <nlohmann/json.hpp>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cctype>
#include <cstdlib>
#include <ctime>
#include <thread>
#include <deque>
#include <filesystem>
#include <fstream>
#include <iostream>
#include <limits>
#include <mutex>
#include <set>

namespace mccs {
namespace {
using Json = nlohmann::json;
using Image = sensor_msgs::msg::Image;
using Clock = std::chrono::steady_clock;
using namespace std::chrono_literals;
namespace fs = std::filesystem;
std::atomic<bool> requested_stop{false};
void stop_signal(int) { requested_stop.store(true); }
std::string env(const char* key, const std::string& fallback = "") {
  const auto* value = std::getenv(key);
  return value && *value ? value : fallback;
}
double setting(const char* key, double fallback, double low, double high) {
  const auto value = std::stod(env(key, std::to_string(fallback)));
  if (!std::isfinite(value) || value < low || value > high) throw std::runtime_error(std::string("Invalid ") + key);
  return value;
}
double capture_setting(const Json& config, const char* key, const char* legacy_env,
                       double fallback, double low, double high, bool whole = false) {
  double value;
  if (config.contains(key)) {
    if (!config.at(key).is_number()) throw std::runtime_error(std::string("Invalid ") + key + ": expected a number");
    value = config.at(key).get<double>();
  } else {
    // Old settings files may still use the previous environment variables.
    value = setting(legacy_env, fallback, low, high);
  }
  if (!std::isfinite(value) || value < low || value > high || (whole && std::floor(value) != value))
    throw std::runtime_error(std::string("Invalid ") + key);
  return value;
}
void event(const Json& data) { std::cout << data.dump() << std::endl; }
std::int64_t stamp(const Image& image) {
  return std::int64_t(image.header.stamp.sec) * 1000000000LL + image.header.stamp.nanosec;
}

class Recorder : public rclcpp::Node {
 public:
  Recorder(Json config, fs::path output, bool calibration, OutputFactory factory)
      : Node(calibration ? "mccs_calibration_recorder" : "mccs_frame_capture"),
        config_(std::move(config)), output_(std::move(output)), calibration_(calibration), factory_(std::move(factory)) {
    ids_ = config_.at("serial_numbers").get<std::vector<std::string>>();
    std::set<std::string> unique;
    for (const auto& id : ids_) {
      if (id.empty() || !std::all_of(id.begin(), id.end(), [](unsigned char c) { return std::isalnum(c) || c == '_'; }) || !unique.insert(id).second)
        throw std::runtime_error("Camera IDs must be unique letters, digits or underscores");
    }
    if (ids_.empty()) throw std::runtime_error("No cameras configured");
    tolerance_ns_ = static_cast<std::int64_t>(setting("RECORD_SYNC_TOLERANCE_MS", 5, 0, 100) * 1e6);
    start_timeout_ = setting("RECORD_START_TIMEOUT_SEC", 15, 1, 120);
    stall_timeout_ = setting("RECORD_STALL_TIMEOUT_SEC", 5, 1, 120);
    buffer_bytes_ = static_cast<std::uint64_t>(setting("RECORD_BUFFER_MIB", 1024, 16, 16384) * 1024 * 1024);
    max_frames_ = calibration_ ? static_cast<std::uint64_t>(capture_setting(config_, "calibration_capture_frames",
        "CALIBRATION_CAPTURE_FRAMES", 30, 3, 999, true)) : 1;
    const auto requested_period = calibration_ ? capture_setting(config_, "calibration_capture_interval_ms",
        "CALIBRATION_CAPTURE_INTERVAL_MS", 500, 1, 60000) : 0;
    period_ns_ = calibration_ ? static_cast<std::int64_t>(std::max(500.0, requested_period) * 1e6) : 0;
    if (calibration_ && requested_period < 500)
      std::cerr << "calibration_capture_interval_ms raised to the 500 ms minimum\n";
    const auto topic_template = env("ROS_IMAGE_TOPIC_TEMPLATE", "/grasshopper/camera_{serial}/image_raw");
    const auto position = topic_template.find("{serial}");
    if (position == std::string::npos || topic_template.find("{serial}", position + 8) != std::string::npos)
      throw std::runtime_error("ROS_IMAGE_TOPIC_TEMPLATE must contain exactly one {serial}");
    queues_.resize(ids_.size());
    dropped_.resize(ids_.size());
    received_.resize(ids_.size()); unmatched_.resize(ids_.size()); startup_unmatched_.resize(ids_.size());
    overflow_.resize(ids_.size()); duplicates_.resize(ids_.size()); interval_skipped_.resize(ids_.size());
    unused_.resize(ids_.size());
    last_stamps_.resize(ids_.size());
    std::vector<std::string> selected_topics;
    if (config_.contains("image_topics")) {
      selected_topics = config_.at("image_topics").get<std::vector<std::string>>();
      if (selected_topics.size() != ids_.size() ||
          std::any_of(selected_topics.begin(), selected_topics.end(), [](const auto& topic) {
            return topic.empty() || topic.front() != '/';
          })) throw std::runtime_error("image_topics must contain one absolute ROS image topic per camera");
    }
    for (std::size_t index = 0; index < ids_.size(); ++index) {
      auto topic = topic_template;
      topic.replace(position, 8, ids_[index]);
      if (!selected_topics.empty()) topic = selected_topics[index];
      topics_.push_back(topic);
      inputs_.push_back(std::make_unique<ImageSubscription>(*this, topic,
          [this, index](Image::ConstSharedPtr image) { receive(index, std::move(image)); }, 2));
    }
  }
  void start_processing() {
    for (auto& worker : inputs_) worker->start([this](const std::exception& error) {
      std::lock_guard<std::mutex> lock(mutex_);
      if (error_.empty()) error_ = std::string("ROS image worker: ") + error.what();
    });
  }
  Json metadata(std::uint64_t frames, const std::string& status, const std::string& error = "") {
    std::lock_guard<std::mutex> lock(mutex_);
    std::vector<std::string> policies;
    for (const auto& input : inputs_) policies.push_back(input->reliability_name());
    return {{"version", 2}, {"status", status}, {"error", error}, {"serial_numbers", ids_},
      {"topics", topics_}, {"width", width_}, {"height", height_},
      {"frames", frames}, {"target_frames", max_frames_}, {"max_skew_ns", max_skew_ns_.load()}, {"sync_tolerance_ns", tolerance_ns_}, {"dropped_frames", dropped_},
      {"received_frames", received_}, {"subscription_reliability", policies}, {"last_source_timestamps_ns", last_stamps_},
      {"closest_match_skew_ns", closest_skew_ == std::numeric_limits<std::int64_t>::max() ? Json(nullptr) : Json(closest_skew_)},
      {"closest_candidate_timestamps_ns", closest_stamps_},
      {"synchronization_strategy", reserved_mode_ ? "reserved_future_set" : "queued_headers"},
      {"frame_discard_reasons", {{"unmatched_timestamps", unmatched_}, {"unmatched_before_first_capture", startup_unmatched_},
                                {"queue_overflow", overflow_}, {"duplicate_timestamps", duplicates_}}},
      {"capture_interval_skipped_frames", interval_skipped_}, {"unused_buffered_frames", unused_},
      {"dropped_frames_description", "Recorder-local discards (unmatched timestamps, queue overflow, duplicate timestamps); not camera/transport loss. Interval sampling is counted separately. max_skew_ns describes saved sets."},
      {"calibration_capture", calibration_}, {"timestamp_clock", "ROS image header"},
      {"capture_format", "png"},
      {"capture_interval_ns", period_ns_},
      {"image_directory", fs::absolute(calibration_ ? output_ / "images" : output_).string()}};
  }
  int record() {
    if (fs::exists(output_)) throw std::runtime_error("Session directory already exists; choose a new name");
    fs::create_directories(output_.parent_path());
    if (!fs::create_directory(output_)) throw std::runtime_error("Cannot reserve session directory");
    std::uint64_t frames = 0;
    std::ofstream timestamps;
    std::unique_ptr<CaptureOutput> destination;
    auto begun = Clock::now(), last_match = begun, last_progress = begun;
    std::vector<std::int64_t> saved_stamps;
    auto last_saved = begun;
    std::string failure;
    try {
      destination = factory_(output_);
      timestamps.open(output_ / "frame_timestamps.jsonl");
      timestamps.exceptions(std::ios::failbit | std::ios::badbit);
      while (!requested_stop.load()) {
        std::vector<Image::ConstSharedPtr> batch;
        {
          std::lock_guard<std::mutex> lock(mutex_);
          if (!error_.empty()) throw std::runtime_error(error_);
          while (std::all_of(queues_.begin(), queues_.end(), [](const auto& queue) { return !queue.empty(); })) {
            auto low = stamp(*queues_[0].front()), high = low;
            std::size_t oldest = 0;
            for (std::size_t i = 1; i < queues_.size(); ++i) {
              const auto time = stamp(*queues_[i].front());
              if (time < low) { low = time; oldest = i; }
              high = std::max(high, time);
            }
            if (high - low < closest_skew_) {
              closest_skew_ = high - low; closest_stamps_.clear();
              for (const auto& queue : queues_) closest_stamps_.push_back(stamp(*queue.front()));
            }
            if (high - low <= tolerance_ns_) {
              for (auto& queue : queues_) { batch.push_back(queue.front()); queue.pop_front(); }
              if (reserved_mode_) reserve_future_set();
              break;
            }
            if (reserved_mode_) { reserve_future_set(); break; }
            queues_[oldest].pop_front();
            ++dropped_[oldest]; ++unmatched_[oldest];
            if (!frames) ++startup_unmatched_[oldest];
          }
        }
        const auto now = Clock::now();
        if (batch.empty()) {
          const auto limit = frames ? stall_timeout_ : start_timeout_;
          if (std::chrono::duration<double>(now - (frames ? last_match : begun)).count() > limit) {
            const auto diagnostics = metadata(frames, "failed");
            throw std::runtime_error("Timed out waiting for synchronized RGB8 images from all cameras; " +
                diagnostics.at("frame_discard_reasons").dump() + "; received_frames=" +
                diagnostics.at("received_frames").dump() + "; tolerance_ns=" + std::to_string(tolerance_ns_) +
                "; closest_match_skew_ns=" + diagnostics.at("closest_match_skew_ns").dump() +
                "; closest_candidate_timestamps_ns=" + diagnostics.at("closest_candidate_timestamps_ns").dump() +
                "; subscription_reliability=" + diagnostics.at("subscription_reliability").dump());
          }
          std::this_thread::sleep_for(1ms);
          continue;
        }
        last_match = now;
        std::vector<std::int64_t> stamps;
        for (const auto& image : batch) stamps.push_back(stamp(*image));
        const auto high = *std::max_element(stamps.begin(), stamps.end());
        if (calibration_ && frames) {
          // Require an interval after the actual previous set, rather than
          // accepting the first set in adjacent time slots. Apply it to every
          // camera timestamp and to elapsed capture time (including bag replay).
          if (std::chrono::duration_cast<std::chrono::nanoseconds>(now - last_saved).count() < period_ns_) {
            for (auto& count : interval_skipped_) ++count;
            continue;
          }
          bool too_soon = false;
          for (std::size_t index = 0; index < stamps.size(); ++index)
            if (stamps[index] - saved_stamps[index] < period_ns_) too_soon = true;
          if (too_soon) {
            for (auto& count : interval_skipped_) ++count;
            continue;
          }
        }
        // The last selected set owns its image messages. Stop intake before PNG
        // compression: a one-shot must not keep buffering full-resolution images
        // (or report discards from them) while writing the only set it needs.
        if (frames + 1 >= max_frames_) stop_receivers();
        max_skew_ns_.store(std::max(max_skew_ns_.load(), high - *std::min_element(stamps.begin(), stamps.end())));
        if (!frames) {
          captured_any_.store(true);
          destination->open(ids_);
          event({{"event", "ready"}, {"width", width_}, {"height", height_}, {"cameras", ids_.size()},
                 {"capture_format", "png"}});
        }
        destination->write(batch, frames);
        timestamps << Json({{"frame", frames}, {"batch_timestamp_ns", high},
          {"capture_elapsed_ns", std::chrono::duration_cast<std::chrono::nanoseconds>(now - begun).count()},
          {"source_timestamps_ns", stamps}, {"skew_ns", high - *std::min_element(stamps.begin(), stamps.end())}}).dump() << '\n';
        timestamps.flush();
        saved_stamps = stamps;
        last_saved = now;
        ++frames;
        if (frames == 1 || now - last_progress > 1s || (max_frames_ && frames == max_frames_)) {
          auto progress = metadata(frames, "recording"); progress["event"] = "progress";
          event(progress); last_progress = now;
        }
        if (max_frames_ && frames >= max_frames_) break;
      }
      if (!frames) throw std::runtime_error("Capture stopped before the first synchronized frame");
      if (calibration_ && frames != max_frames_) throw std::runtime_error("Calibration capture was cancelled before all image sets were saved");
    } catch (const std::exception& error) { failure = error.what(); }
    stop_receivers();
    if (destination) {
      try { destination->finish(); } catch (const std::exception& error) { if (failure.empty()) failure = error.what(); }
    }
    try { if (timestamps.is_open()) timestamps.close(); }
    catch (const std::exception& error) { if (failure.empty()) failure = error.what(); }
    auto manifest = metadata(frames, failure.empty() ? "complete" : "failed", failure);
    manifest["config"] = config_;
    std::ofstream file(output_ / "session.json");
    file.exceptions(std::ios::failbit | std::ios::badbit);
    file << manifest.dump(2) << '\n'; file.close();
    manifest["event"] = "complete";
    event(manifest);
    return failure.empty() ? 0 : 1;
  }
 private:
  void stop_receivers() {
    {
      std::lock_guard<std::mutex> lock(mutex_);
      accepting_images_ = false;
      for (std::size_t index = 0; index < queues_.size(); ++index) {
        unused_[index] += queues_[index].size();
        queues_[index].clear();
      }
    }
    for (auto& worker : inputs_) worker->stop();
  }
  // Called with mutex_ held. Coordinate a future exposure when the byte budget
  // cannot retain the full inter-camera delivery lag. Every camera holds one
  // candidate for the same target, rather than independently chasing newer heads.
  void reserve_future_set() {
    reserved_mode_ = true;
    reserved_stamp_ = 0;
    reserved_floor_ = *std::max_element(last_stamps_.begin(), last_stamps_.end()) + tolerance_ns_ + 1;
    for (std::size_t index = 0; index < queues_.size(); ++index) {
      dropped_[index] += queues_[index].size();
      overflow_[index] += queues_[index].size();
      queues_[index].clear();
    }
  }
  void receive(std::size_t index, Image::ConstSharedPtr image) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (!accepting_images_ || !error_.empty()) return;
    ++received_[index];
    const auto fail = [this, index](const std::string& text) { error_ = "Camera " + ids_[index] + ": " + text; };
    if (image->encoding != "rgb8" || !image->width || !image->height ||
        image->width > std::numeric_limits<int>::max() || image->height > std::numeric_limits<int>::max() ||
        image->step > std::numeric_limits<int>::max() || std::uint64_t(image->step) < std::uint64_t(image->width) * 3 ||
        image->data.size() < std::uint64_t(image->step) * image->height) {
      fail("expected complete rgb8 images with positive dimensions"); return;
    }
    if (!width_) { width_ = static_cast<int>(image->width); height_ = static_cast<int>(image->height); }
    if (image->width != static_cast<unsigned>(width_) || image->height != static_cast<unsigned>(height_)) {
      fail("all cameras must keep the same resolution (expected " + std::to_string(width_) + "x" + std::to_string(height_) + ")"); return;
    }
    const auto time = stamp(*image);
    if (image->header.stamp.sec < 0 || image->header.stamp.nanosec >= 1000000000 || time <= 0) {
      fail("a nonzero ROS header timestamp is required for synchronization"); return;
    }
    if (time < last_stamps_[index]) { fail("ROS image timestamps moved backwards"); return; }
    if (time == last_stamps_[index]) { ++dropped_[index]; ++duplicates_[index]; return; }
    last_stamps_[index] = time;
    if (reserved_mode_) {
      if (!reserved_stamp_ && time >= reserved_floor_) reserved_stamp_ = time;
      if (!reserved_stamp_ || time < reserved_stamp_ - tolerance_ns_) {
        ++dropped_[index]; ++unmatched_[index];
        if (!captured_any_.load()) ++startup_unmatched_[index];
        return;
      }
      if (!queues_[index].empty()) { ++dropped_[index]; ++overflow_[index]; return; }
      queues_[index].push_back(std::move(image));
      return;
    }
    // At least one frame per camera is necessary to form a synchronized set.
    // Additional history shares one byte budget across the rig, rather than
    // retaining up to 19.7 GB for eight 5064-square RGB8 cameras.
    std::uint64_t queued_bytes = 0;
    for (const auto& queued : queues_[index]) queued_bytes += queued->data.size();
    if (!queues_[index].empty() && (queues_[index].size() >= 32 ||
        queued_bytes + image->data.size() > buffer_bytes_ / ids_.size())) {
      reserve_future_set();
      ++dropped_[index]; ++overflow_[index];
      return;
    }
    queues_[index].push_back(std::move(image));
  }
  Json config_;
  fs::path output_;
  bool calibration_;
  OutputFactory factory_;
  std::vector<std::string> ids_, topics_;
  std::vector<std::deque<Image::ConstSharedPtr>> queues_;
  std::vector<std::uint64_t> dropped_, received_, unmatched_, startup_unmatched_, overflow_, duplicates_, interval_skipped_, unused_;
  bool accepting_images_{true}, reserved_mode_{false};
  std::atomic<bool> captured_any_{false};
  std::int64_t reserved_floor_{0}, reserved_stamp_{0};
  std::vector<std::int64_t> last_stamps_;
  std::mutex mutex_;
  std::string error_;
  int width_{0}, height_{0};
  std::int64_t closest_skew_{std::numeric_limits<std::int64_t>::max()};
  std::vector<std::int64_t> closest_stamps_;
  std::int64_t tolerance_ns_{5000000};
  std::uint64_t max_frames_{0};
  std::atomic<std::int64_t> max_skew_ns_{0};
  std::int64_t period_ns_{0};
  std::uint64_t buffer_bytes_{0};
  double start_timeout_{15}, stall_timeout_{5};
  // Join intake before releasing queues, synchronization state or subscriptions.
  std::vector<std::unique_ptr<ImageSubscription>> inputs_;
};
} // namespace

int run_recorder(int argc, char** argv, bool calibration, OutputFactory factory) {
  if (argc > 1 && std::string(argv[1]) == "--help") {
    std::cout << "Usage: calibration_tab_ros2_image_recorder [--frame] [calibration.json] [new-output-directory]\n"
                 "RGB8 images, matching nonzero ROS header timestamps, equal resolution.\n"
                 "Synchronization: RECORD_SYNC_TOLERANCE_MS, RECORD_START_TIMEOUT_SEC, RECORD_STALL_TIMEOUT_SEC.\n";
    if (calibration)
      std::cout << "Output: lossless images/cam<serial>-0001.png, frame_timestamps.jsonl, session.json.\n"
                   "Synchronized calibration sets are saved at least 500 ms apart.\n"
                   "Settings JSON: calibration_capture_frames (30), calibration_capture_interval_ms (500).\n"
                   "Environment: CALIBRATION_OUTPUT_DIR, CALIBRATION_DATA.\n";
    else std::cout << "Output: one synchronized cam<serial>.png per camera, frame_timestamps.jsonl, session.json.\n";
    return 0;
  }
  std::signal(SIGINT, stop_signal); std::signal(SIGTERM, stop_signal);
  int result = 1;
  try {
    std::ifstream input(argc > 1 ? argv[1] : env("CAMERA_CALIBRATION_FILE", "/home/docker/workspace/cfg/CameraCalibrationSettings.json"));
    if (!input) throw std::runtime_error("Cannot open camera calibration settings");
    const auto config = Json::parse(input);
    if (argc > 3) throw std::runtime_error("Too many arguments; see --help");
    auto output = argc > 2 ? std::string(argv[2]) : env("CALIBRATION_OUTPUT_DIR");
    if (output.empty()) {
      const auto now = std::chrono::system_clock::to_time_t(std::chrono::system_clock::now());
      std::tm local{};
      localtime_r(&now, &local);
      char timestamp[32]{};
      std::strftime(timestamp, sizeof(timestamp), "%Y-%m-%d-%H-%M-%S", &local);
      output = (fs::path(env("CALIBRATION_DATA", "/home/docker/workspace/data")) /
          (calibration ? "calibration" : "recordings") / ((calibration ? std::string() : "frame_") + timestamp)).string();
    }
    rclcpp::init(0, nullptr, rclcpp::InitOptions(), rclcpp::SignalHandlerOptions::None);
    auto node = std::make_shared<Recorder>(config, output, calibration, std::move(factory));
    node->start_processing();
    result = node->record();
  } catch (const std::exception& error) {
    event({{"event", "error"}, {"error", error.what()}});
  }
  rclcpp::shutdown();
  return result;
}
} // namespace mccs

namespace {
namespace fs = std::filesystem;

class PngCapture final : public mccs::CaptureOutput {
 public:
  PngCapture(const fs::path& directory, bool frame) : images_(frame ? directory : directory / "images"), frame_(frame) {
    if (!frame && !fs::create_directory(images_)) throw std::runtime_error("Calibration image directory already exists");
  }
  void open(const std::vector<std::string>& serials) override { serials_ = serials; }
  void write(const mccs::ImageBatch& batch, std::uint64_t frame_index) override {
    if (batch.size() != serials_.size()) throw std::runtime_error("Incomplete calibration image set");
    std::vector<fs::path> temporary, destinations, published;
    try {
      for (std::size_t i = 0; i < batch.size(); ++i) {
        std::ostringstream name;
        name << "cam" << serials_[i];
        if (!frame_) name << '-' << std::setw(4) << std::setfill('0') << frame_index + 1;
        const auto destination = images_ / (name.str() + ".png");
        if (fs::exists(destination)) throw std::runtime_error("Calibration image already exists: " + destination.string());
        destinations.push_back(destination);
        temporary.push_back(images_ / (name.str() + ".tmp.png"));
        const auto& image = *batch[i];
        cv::Mat rgb(static_cast<int>(image.height), static_cast<int>(image.width), CV_8UC3,
                    const_cast<std::uint8_t*>(image.data.data()), image.step), bgr;
        // OpenCV expects BGR for PNG writing. Pixel values and source resolution
        // are preserved exactly; no resizing, color correction or video codec.
        cv::cvtColor(rgb, bgr, cv::COLOR_RGB2BGR);
        if (!cv::imwrite(temporary.back().string(), bgr, {cv::IMWRITE_PNG_COMPRESSION, 1}))
          throw std::runtime_error("Cannot save calibration PNG: " + destination.string());
      }
      for (std::size_t i = 0; i < temporary.size(); ++i) {
        fs::rename(temporary[i], destinations[i]);
        published.push_back(destinations[i]);
      }
    } catch (...) {
      // Retain previous complete sets, but do not leave a partial current set.
      std::error_code ignored;
      for (const auto& path : temporary) fs::remove(path, ignored);
      for (const auto& path : published) fs::remove(path, ignored);
      throw;
    }
  }
  void finish() override {}
 private:
  fs::path images_;
  bool frame_;
  std::vector<std::string> serials_;
};
}

int main(int argc, char** argv) {
  const bool frame = argc > 1 && std::string(argv[1]) == "--frame";
  return mccs::run_recorder(frame ? argc - 1 : argc, frame ? argv + 1 : argv, !frame, [frame](const fs::path& directory) {
    return std::make_unique<PngCapture>(directory, frame);
  });
}
