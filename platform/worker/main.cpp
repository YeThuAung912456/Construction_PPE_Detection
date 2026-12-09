#include <grpcpp/grpcpp.h>
#include <gst/app/gstappsink.h>
#include <gst/video/video.h>
#include <onnxruntime_cxx_api.h>
#include <opencv2/dnn.hpp>
#include <opencv2/imgcodecs.hpp>
#include <opencv2/imgproc.hpp>

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <cmath>
#include <csignal>
#include <cstdlib>
#include <deque>
#include <iostream>
#include <memory>
#include <mutex>
#include <random>
#include <regex>
#include <sstream>
#include <stdexcept>
#include <string>
#include <syncstream>
#include <thread>
#include <vector>
#include "incident.grpc.pb.h"

using namespace std::chrono_literals;
using Clock = std::chrono::steady_clock;
namespace events = siteguard::v1;
std::atomic<bool> stopping{false};
static_assert(std::atomic<bool>::is_always_lock_free);

std::string setting(const char* key, const char* fallback) {
    const auto* value = std::getenv(key);
    return value && *value ? value : fallback;
}

int64_t timestamp() {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
}

struct Detection {
    cv::Rect box;
    int category;
};

class Detector {
    Ort::Env env_{ORT_LOGGING_LEVEL_WARNING, "siteguard"};
    Ort::Session session_{nullptr};
    std::string input_, output_;
    Ort::MemoryInfo memory_ = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
    bool yolo11_, decoded_;
    int height_{640}, width_{640};
    std::vector<std::array<int, 3>> grid_;

public:
    Detector(const std::string& filename, const std::string& format, bool decoded)
        : yolo11_(format == "yolo11"), decoded_(decoded) {
        if (!yolo11_ && format != "yolox") throw std::runtime_error("MODEL_FORMAT must be yolo11 or yolox");
        Ort::SessionOptions options;
        const auto threads = std::stoi(setting("INFERENCE_THREADS", "2"));
        if (threads < 1 || threads > 32) throw std::runtime_error("INFERENCE_THREADS must be 1–32");
        options.SetIntraOpNumThreads(threads);
        options.AddConfigEntry("session.intra_op.allow_spinning", "0");
        options.SetGraphOptimizationLevel(GraphOptimizationLevel::ORT_ENABLE_ALL);
        const auto provider = setting("INFERENCE_PROVIDER", "CPU");
        if (provider == "OpenVINO") {
            const auto device = setting("OPENVINO_DEVICE", "CPU");
            const char* keys[] = {"device_type"};
            const char* values[] = {device.c_str()};
            Ort::ThrowOnError(Ort::GetApi().SessionOptionsAppendExecutionProvider_OpenVINO_V2(options, keys, values, 1));
        } else if (provider != "CPU") {
            throw std::runtime_error("INFERENCE_PROVIDER must be CPU or OpenVINO");
        }
        session_ = Ort::Session(env_, filename.c_str(), options);
        if (session_.GetInputCount() != 1 || session_.GetOutputCount() != 1)
            throw std::runtime_error("expected one model input and one output");
        Ort::AllocatorWithDefaultOptions allocator;
        input_ = session_.GetInputNameAllocated(0, allocator).get();
        output_ = session_.GetOutputNameAllocated(0, allocator).get();
        auto type = session_.GetInputTypeInfo(0);
        const auto input = type.GetTensorTypeAndShapeInfo().GetShape();
        if (type.GetTensorTypeAndShapeInfo().GetElementType() != ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT ||
            input.size() != 4 || (input[1] != -1 && input[1] != 3) || input[0] > 1 ||
            input[2] > 2048 || input[3] > 2048)
            throw std::runtime_error("expected float32 NCHW image input");
        if (input[2] > 0) height_ = static_cast<int>(input[2]);
        if (input[3] > 0) width_ = static_cast<int>(input[3]);
        if (height_ % 32 || width_ % 32) throw std::runtime_error("model dimensions must be multiples of 32");
        if (yolo11_ || decoded_) return;
        for (int stride : {8, 16, 32})
            for (int y = 0; y < height_ / stride; ++y)
                for (int x = 0; x < width_ / stride; ++x) grid_.push_back({x, y, stride});
    }

    std::vector<Detection> detect(const cv::Mat& frame) {
        const float scale = std::min(static_cast<float>(width_) / frame.cols, static_cast<float>(height_) / frame.rows);
        cv::Mat padded(height_, width_, CV_8UC3, cv::Scalar(114, 114, 114));
        const auto resizeLength = [this, scale](int length) {
            return std::max(1, yolo11_ ? static_cast<int>(std::lround(length * scale))
                                       : static_cast<int>(length * scale));
        };
        const int resizedWidth = std::min(width_, resizeLength(frame.cols));
        const int resizedHeight = std::min(height_, resizeLength(frame.rows));
        const cv::Rect area(yolo11_ ? (width_ - resizedWidth) / 2 : 0,
                            yolo11_ ? (height_ - resizedHeight) / 2 : 0, resizedWidth, resizedHeight);
        cv::resize(frame, padded(area), area.size(), 0, 0, cv::INTER_LINEAR);
        auto blob = cv::dnn::blobFromImage(padded, yolo11_ ? 1.0 / 255 : 1.0, {}, {}, yolo11_);
        const std::array<int64_t, 4> shape{1, 3, height_, width_};
        auto tensor = Ort::Value::CreateTensor<float>(memory_, blob.ptr<float>(), blob.total(), shape.data(), shape.size());
        std::array<const char*, 1> inputs{input_.c_str()}, outputs{output_.c_str()};
        auto predictions = session_.Run(Ort::RunOptions{nullptr}, inputs.data(), &tensor, 1, outputs.data(), 1);
        const auto info = predictions.front().GetTensorTypeAndShapeInfo();
        const auto dimensions = info.GetShape();
        if (dimensions.size() != 3 || dimensions[0] != 1 ||
            info.GetElementType() != ONNX_TENSOR_ELEMENT_DATA_TYPE_FLOAT)
            throw std::runtime_error("expected a float32 detection tensor");
        if (yolo11_ && (dimensions[1] != 12 || dimensions[2] <= 0))
            throw std::runtime_error("expected finalboss YOLO11 output [1, 12, anchors]");
        if (!yolo11_ && (dimensions[1] <= 0 || dimensions[2] != 8 ||
            (!decoded_ && dimensions[1] != static_cast<int64_t>(grid_.size()))))
            throw std::runtime_error("expected YOLOX output [1, anchors, 8]");
        const auto anchors = yolo11_ ? dimensions[2] : dimensions[1];
        const auto* values = predictions.front().GetTensorData<float>();
        std::array<std::vector<cv::Rect>, 3> boxes;
        std::array<std::vector<float>, 3> scores;
        // finalboss class order follows the original checkpoint metadata.
        constexpr std::array<int, 8> finalbossCategories{1, 1, 1, 0, 1, 2, 1, 1};
        for (int64_t i = 0; i < anchors; ++i) {
            const auto at = [&](int channel) { return values[yolo11_ ? channel * anchors + i : i * 8 + channel]; };
            const int classes = yolo11_ ? 8 : 3;
            const int firstClass = yolo11_ ? 4 : 5;
            int best = 0;
            for (int j = 1; j < classes; ++j)
                if (at(firstClass + j) > at(firstClass + best)) best = j;
            const int category = yolo11_ ? finalbossCategories[best] : best;
            const float confidence = (yolo11_ ? 1.0f : at(4)) * at(firstClass + best);
            if (!std::isfinite(confidence) || confidence < 0.35f) continue;
            float x = at(0), y = at(1), w = at(2), h = at(3);
            if (!yolo11_ && !decoded_) {
                auto [gx, gy, stride] = grid_[i];
                x = (x + gx) * stride; y = (y + gy) * stride;
                w = std::exp(w) * stride; h = std::exp(h) * stride;
            }
            if (!std::isfinite(x) || !std::isfinite(y) || !std::isfinite(w) || !std::isfinite(h) || w <= 0 || h <= 0) continue;
            const auto bound = [scale](float value, int offset, int limit) {
                return static_cast<int>(std::clamp((value - offset) / scale, 0.0f, static_cast<float>(limit)));
            };
            const cv::Point top(bound(x - w / 2, area.x, frame.cols), bound(y - h / 2, area.y, frame.rows));
            const cv::Point bottom(bound(x + w / 2, area.x, frame.cols), bound(y + h / 2, area.y, frame.rows));
            if (bottom.x <= top.x || bottom.y <= top.y) continue;
            boxes[category].emplace_back(top, bottom);
            scores[category].push_back(confidence);
        }
        std::vector<Detection> selected;
        for (int category = 0; category < 3; ++category) {
            std::vector<int> keep;
            cv::dnn::NMSBoxes(boxes[category], scores[category], 0.35f, 0.45f, keep);
            for (int index : keep) selected.push_back({boxes[category][index], category});
        }
        return selected;
    }
};

struct Pipeline {
    GstElement* element = nullptr;
    GstElement* sink = nullptr;
    ~Pipeline() {
        if (element) gst_element_set_state(element, GST_STATE_NULL);
        if (sink) gst_object_unref(sink);
        if (element) gst_object_unref(element);
    }
    Pipeline() = default;
    Pipeline(const Pipeline&) = delete;
    Pipeline& operator=(const Pipeline&) = delete;
};

void open(Pipeline& pipeline, const std::string& stream, int maxRate) {
    GError* error = nullptr;
    std::string description = "uridecodebin name=source ! ";
    if (maxRate > 0) description += "videorate drop-only=true max-rate=" + std::to_string(maxRate) + " ! ";
    description +=
        "videoconvert ! videoscale ! "
        "video/x-raw,format=BGR,width=960,height=540,pixel-aspect-ratio=1/1 ! "
        "appsink name=frames max-buffers=1 drop=true sync=false";
    pipeline.element = gst_parse_launch(description.c_str(), &error);
    if (error) {
        std::string message = error->message;
        g_error_free(error);
        throw std::runtime_error(message);
    }
    if (!pipeline.element) throw std::runtime_error("GStreamer pipeline unavailable");
    auto* source = gst_bin_get_by_name(GST_BIN(pipeline.element), "source");
    pipeline.sink = gst_bin_get_by_name(GST_BIN(pipeline.element), "frames");
    if (!source || !pipeline.sink) {
        if (source) gst_object_unref(source);
        throw std::runtime_error("missing GStreamer pipeline elements");
    }
    g_signal_connect(source, "source-setup", G_CALLBACK(+[](GstElement*, GstElement* child, gpointer) {
        if (g_object_class_find_property(G_OBJECT_GET_CLASS(child), "protocols"))
            gst_util_set_object_arg(G_OBJECT(child), "protocols", "tcp");
    }), nullptr);
    if (maxRate > 0) {
        g_signal_connect(source, "deep-element-added", G_CALLBACK(+[](GstBin*, GstBin*, GstElement* child, gpointer) {
            if (g_object_class_find_property(G_OBJECT_GET_CLASS(child), "max-threads"))
                gst_util_set_object_arg(G_OBJECT(child), "max-threads", "1");
        }), nullptr);
    }
    g_object_set(source, "uri", stream.c_str(), nullptr);
    gst_object_unref(source);
    if (gst_element_set_state(pipeline.element, GST_STATE_PLAYING) == GST_STATE_CHANGE_FAILURE)
        throw std::runtime_error("GStreamer could not start");
}

cv::Mat readFrame(GstElement* sink) {
    const auto unref = [](GstSample* sample) { gst_sample_unref(sample); };
    std::unique_ptr<GstSample, decltype(unref)> sample(
        gst_app_sink_try_pull_sample(GST_APP_SINK(sink), 5 * GST_SECOND), unref);
    if (!sample) return {};
    GstVideoInfo info;
    GstVideoFrame video;
    if (!gst_video_info_from_caps(&info, gst_sample_get_caps(sample.get())) ||
        !gst_video_frame_map(&video, &info, gst_sample_get_buffer(sample.get()), GST_MAP_READ)) return {};
    cv::Mat frame;
    try {
        frame = cv::Mat(GST_VIDEO_INFO_HEIGHT(&info), GST_VIDEO_INFO_WIDTH(&info), CV_8UC3,
                        GST_VIDEO_FRAME_PLANE_DATA(&video, 0),
                        GST_VIDEO_FRAME_PLANE_STRIDE(&video, 0)).clone();
    } catch (...) {
        gst_video_frame_unmap(&video);
        throw;
    }
    gst_video_frame_unmap(&video);
    return frame;
}

struct Track {
    cv::Rect box;
    Clock::time_point seen;
    std::array<int, 2> missing{};
    std::array<bool, 2> reported{};
    bool matched = false;
};

double overlap(const cv::Rect& a, const cv::Rect& b) {
    const double intersection = (a & b).area();
    return intersection / (a.area() + b.area() - intersection);
}

const Detection* findPPE(const std::vector<Detection>& detections, const cv::Rect& person, int category) {
    const auto match = std::find_if(detections.begin(), detections.end(), [&](const Detection& detection) {
        if (detection.category != category) return false;
        const cv::Point center(detection.box.x + detection.box.width / 2, detection.box.y + detection.box.height / 2);
        const double height = static_cast<double>(center.y - person.y) / person.height;
        const bool horizontallyAligned = center.x >= person.x && center.x < person.br().x;
        return horizontallyAligned && (category == 1 ? height >= -0.12 && height <= 0.28 : height >= 0.16 && height <= 0.76);
    });
    return match == detections.end() ? nullptr : &*match;
}

void drawEvidenceBox(cv::Mat& image, const cv::Rect& box, const char* label, const cv::Scalar& color) {
    constexpr int font = cv::FONT_HERSHEY_SIMPLEX;
    constexpr double scale = 0.57;
    constexpr int padding = 6;
    int baseline = 0;
    const auto text = cv::getTextSize(label, font, scale, 1, &baseline);
    const int width = std::min(image.cols, text.width + 2 * padding);
    const int height = text.height + baseline + 2 * padding;
    const int x = std::clamp(box.x, 0, image.cols - width);
    const int y = std::clamp(box.y >= height ? box.y - height : box.y, 0, std::max(0, image.rows - height));
    cv::rectangle(image, box, color, 2, cv::LINE_AA);
    cv::rectangle(image, cv::Rect(x, y, width, std::min(height, image.rows)), color, cv::FILLED);
    cv::putText(image, label, {x + padding, y + padding + text.height}, font, scale,
                cv::Scalar(255, 255, 255), 1, cv::LINE_AA);
}

std::vector<unsigned char> encodeEvidence(const cv::Mat& frame, const cv::Rect& person,
                                          const std::array<const Detection*, 2>& ppe) {
    cv::Mat image = frame.clone();
    const cv::Scalar teal(109, 105, 0), red(65, 44, 173);
    if (ppe[1]) drawEvidenceBox(image, ppe[1]->box, "Safety vest", teal);
    if (ppe[0]) drawEvidenceBox(image, ppe[0]->box, "Hard hat", teal);
    const char* label = ppe[0] ? "Missing safety vest" :
        ppe[1] ? "Missing hard hat" : "Missing hard hat and vest";
    drawEvidenceBox(image, person, label, red);
    std::vector<unsigned char> jpeg;
    if (!cv::imencode(".jpg", image, jpeg, {cv::IMWRITE_JPEG_QUALITY, 88}))
        throw std::runtime_error("could not encode incident snapshot");
    return jpeg;
}

class Reporter {
    std::unique_ptr<events::EventIngest::Stub> stub_;
    std::deque<events::IncidentEvent> pending_;
    std::string camera_, run_;
    uint64_t sequence_ = 0;

public:
    Reporter(const std::string& address, const std::string& camera)
        : stub_(events::EventIngest::NewStub(grpc::CreateChannel(address, grpc::InsecureChannelCredentials()))),
          camera_(camera), run_(std::to_string(timestamp()) + "-" + std::to_string(std::random_device{}())) {}

    std::string id() { return run_ + "-" + std::to_string(++sequence_); }

    void enqueue(const char* violation, const char* severity, const std::vector<unsigned char>& jpeg) {
        if (pending_.size() >= 128) {
            std::cerr << "incident queue is full; oldest pending event dropped\n";
            pending_.pop_front();
        }
        auto& event = pending_.emplace_back();
        event.set_id(id());
        event.set_camera_id(camera_);
        event.set_timestamp_ms(timestamp());
        event.set_violation(violation);
        event.set_severity(severity);
        event.set_jpeg(jpeg.data(), jpeg.size());
    }

    void flush() {
        for (int count = 0; count < 8 && !pending_.empty(); ++count) {
            grpc::ClientContext context;
            context.set_deadline(std::chrono::system_clock::now() + 700ms);
            events::Receipt receipt;
            const auto status = stub_->ReportIncident(&context, pending_.front(), &receipt);
            if (!status.ok()) {
                if (status.error_code() != grpc::StatusCode::INVALID_ARGUMENT) return;
                std::cerr << "incident rejected: " << status.error_message() << '\n';
            }
            pending_.pop_front();
        }
    }

    void observe(uint32_t workers, uint32_t compliant) {
        grpc::ClientContext context;
        context.set_deadline(std::chrono::system_clock::now() + 700ms);
        events::FrameObservation frame;
        frame.set_id(id());
        frame.set_camera_id(camera_);
        frame.set_timestamp_ms(timestamp());
        frame.set_workers(workers);
        frame.set_compliant(compliant);
        events::Receipt receipt;
        const auto status = stub_->ObserveFrame(&context, frame, &receipt);
        if (!status.ok())
            std::osyncstream(std::cerr) << "worker " << camera_ << ": frame observation not recorded: "
                                        << status.error_message() << '\n';
    }
};

void process(Detector& detector, std::mutex& inference, Reporter& reporter,
             const std::string& stream, std::chrono::milliseconds interval, int maxRate) {
    Pipeline pipeline;
    open(pipeline, stream, maxRate);
    std::vector<Track> tracks;
    auto next = Clock::now(), nextObservation = next;
    while (!stopping) {
        const cv::Mat frame = readFrame(pipeline.sink);
        if (frame.empty()) throw std::runtime_error("stream stalled or ended; reconnecting");
        const auto now = Clock::now();
        if (now < next) continue;
        next = now + interval;
        std::vector<Detection> detections;
        {
            const std::lock_guard lock(inference);
            if (stopping) return;
            detections = detector.detect(frame);
        }
        std::erase_if(tracks, [now, interval](const Track& track) { return now - track.seen > std::max(2500ms, interval * 3); });
        for (auto& track : tracks) track.matched = false;
        uint32_t workers = 0, compliant = 0;
        for (const auto& detection : detections) {
            if (detection.category != 0) continue;
            ++workers;
            Track* best = nullptr;
            double score = 0.25;
            for (auto& track : tracks) {
                const double iou = overlap(track.box, detection.box);
                if (!track.matched && iou > score) { best = &track; score = iou; }
            }
            if (!best) best = &tracks.emplace_back(Track{detection.box, now});
            best->box = detection.box;
            best->seen = now;
            best->matched = true;
            const std::array<const Detection*, 2> ppe{
                findPPE(detections, detection.box, 1), findPPE(detections, detection.box, 2),
            };
            std::vector<unsigned char> jpeg;
            for (int item = 0; item < 2; ++item) {
                if (ppe[item]) {
                    best->missing[item] = 0;
                    best->reported[item] = false;
                    continue;
                }
                best->missing[item] = std::min(3, best->missing[item] + 1);
                if (best->missing[item] < 3 || best->reported[item]) continue;
                if (jpeg.empty()) jpeg = encodeEvidence(frame, detection.box, ppe);
                reporter.enqueue(item == 0 ? "Missing hard hat" : "Missing safety vest",
                                 item == 0 ? "High" : "Medium", jpeg);
                best->reported[item] = true;
            }
            if (ppe[0] && ppe[1]) ++compliant;
        }
        if (now >= nextObservation) {
            reporter.observe(workers, compliant);
            nextObservation = now + 5s;
        }
        reporter.flush();
    }
}

struct CameraInput {
    std::string id, stream;
};

std::vector<CameraInput> cameraInputs() {
    const auto units = setting("WORKER_UNIT_IDS", "");
    if (units.empty())
        return {{setting("CAMERA_ID", "CAM-01"), setting("STREAM_URL", "rtsp://mediamtx:8554/site")}};
    static const std::regex unitID("CCTV-[0-9]{6}");
    std::vector<CameraInput> cameras;
    std::istringstream list(units);
    for (std::string id; std::getline(list, id, ',');) {
        if (!std::regex_match(id, unitID) || cameras.size() == 16 ||
            std::any_of(cameras.begin(), cameras.end(), [&](const auto& camera) { return camera.id == id; }))
            throw std::runtime_error("WORKER_UNIT_IDS must contain up to 16 distinct CCTV-000000 IDs");
        cameras.push_back({id, "rtsp://mediamtx:8554/approved_" + id});
    }
    if (units.back() == ',') throw std::runtime_error("WORKER_UNIT_IDS ends with an empty ID");
    return cameras;
}

void runCamera(const CameraInput& camera, Detector& detector, std::mutex& inference,
               std::chrono::milliseconds interval, int maxRate, std::atomic<bool>& failed) {
    try {
        Reporter reporter(setting("INGEST_ADDRESS", "backend:9090"), camera.id);
        std::osyncstream(std::cout) << "worker " << camera.id << ": inference input started" << std::endl;
        while (!stopping) {
            try { process(detector, inference, reporter, camera.stream, interval, maxRate); }
            catch (const Ort::Exception&) { throw; }
            catch (const std::exception& error) {
                std::osyncstream(std::cerr) << "worker " << camera.id << ": " << error.what() << '\n';
                for (int attempt = 0; attempt < 20 && !stopping; ++attempt) std::this_thread::sleep_for(100ms);
            }
        }
    } catch (const std::exception& error) {
        std::osyncstream(std::cerr) << "worker " << camera.id << " stopped: " << error.what() << '\n';
        failed = true;
        stopping = true;
    }
}

int main(int argc, char** argv) {
    std::signal(SIGINT, [](int) { stopping = 1; });
    std::signal(SIGTERM, [](int) { stopping = 1; });
    gst_init(nullptr, nullptr);
    try {
        const auto cameras = cameraInputs();
        if (cameras.size() > 1) cv::setNumThreads(1);
        const auto interval = std::chrono::milliseconds(std::stoi(setting("FRAME_INTERVAL_MS", "500")));
        if (interval < 100ms || interval > 5s) throw std::runtime_error("FRAME_INTERVAL_MS must be 100–5000");
        const int maxRate = cameras.size() > 1 ? static_cast<int>((999 + interval.count()) / interval.count()) : 0;
        Detector detector(setting("MODEL_PATH", "/models/ppe.onnx"), setting("MODEL_FORMAT", "yolox"),
                          setting("YOLOX_DECODED", "false") == "true");
        if (argc == 2 && std::string(argv[1]) == "--check-model") {
            const cv::Mat sample(540, 960, CV_8UC3, cv::Scalar(114, 114, 114));
            const auto detections = detector.detect(sample);
            std::cout << "Model inference passed (" << detections.size() << " detections on a blank frame)\n";
            return EXIT_SUCCESS;
        }
        std::atomic<bool> failed{false};
        std::mutex inference;
        {
            std::vector<std::jthread> workers;
            try {
                for (const auto& camera : cameras) {
                    workers.emplace_back([&, camera] { runCamera(camera, detector, inference, interval, maxRate, failed); });
                }
            } catch (...) {
                stopping = true;
                throw;
            }
        }
        if (failed) return EXIT_FAILURE;
    } catch (const std::exception& error) {
        std::cerr << "worker stopped: " << error.what() << '\n';
        return EXIT_FAILURE;
    }
}
