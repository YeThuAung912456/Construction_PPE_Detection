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
#include <map>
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
#include "BYTETracker.h"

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
    float confidence = 1;
    uint32_t trackID = 0;
};

void trackPeople(BYTETracker& tracker, std::vector<Detection>& detections, cv::Size frameSize) {
    std::vector<Object> people;
    for (const auto& detection : detections) {
        if (detection.category != 0) continue;
        people.push_back({cv::Rect2f(detection.box), 0, detection.confidence});
        if (people.size() == 200) break;
    }
    std::erase_if(detections, [](const Detection& detection) { return detection.category == 0; });
    const cv::Rect frame({0, 0}, frameSize);
    for (const auto& track : tracker.update(people)) {
        const auto& rect = track.tlwh;
        const auto box = cv::Rect(cvRound(rect[0]), cvRound(rect[1]), cvRound(rect[2]), cvRound(rect[3])) & frame;
        if (!box.empty()) detections.push_back({box, 0, track.score, static_cast<uint32_t>(track.track_id)});
    }
}

std::string trackedLabel(const std::string& label, uint32_t id) {
    return id ? label + " #" + std::to_string(id) : label;
}

class Detector {
    Ort::Env env_{ORT_LOGGING_LEVEL_WARNING, "siteguard"};
    Ort::Session session_{nullptr};
    std::string input_, output_;
    Ort::MemoryInfo memory_ = Ort::MemoryInfo::CreateCpu(OrtArenaAllocator, OrtMemTypeDefault);
    bool yolo11_, decoded_, coco_, byteTracking_;
    int height_{640}, width_{640};
    std::vector<std::array<int, 3>> grid_;

public:
    Detector(const std::string& filename, const std::string& format, bool decoded)
        : yolo11_(format == "yolo11" || format == "yolo11-bytetrack" || format == "coco"),
          decoded_(decoded), coco_(format == "coco"), byteTracking_(format == "yolo11-bytetrack") {
        if (format == "monitor" || format == "motion" || format == "online") return;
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
        if (yolo11_ && (dimensions[1] != (coco_ ? 84 : 12) || dimensions[2] <= 0))
            throw std::runtime_error("unexpected YOLO class count or anchor dimension");
        if (!yolo11_ && (dimensions[1] <= 0 || dimensions[2] != 8 ||
            (!decoded_ && dimensions[1] != static_cast<int64_t>(grid_.size()))))
            throw std::runtime_error("expected YOLOX output [1, anchors, 8]");
        const auto anchors = yolo11_ ? dimensions[2] : dimensions[1];
        const auto* values = predictions.front().GetTensorData<float>();
        std::array<std::vector<cv::Rect>, 5> boxes;
        std::array<std::vector<float>, 5> scores;
        // finalboss class order follows the original checkpoint metadata.
        constexpr std::array<int, 8> finalbossCategories{1, 1, 1, 0, 1, 2, 1, 1};
        for (int64_t i = 0; i < anchors; ++i) {
            const auto at = [&](int channel) { return values[yolo11_ ? channel * anchors + i : i * 8 + channel]; };
            const int classes = coco_ ? 80 : yolo11_ ? 8 : 3;
            const int firstClass = yolo11_ ? 4 : 5;
            int best = 0;
            for (int j = 1; j < classes; ++j)
                if (at(firstClass + j) > at(firstClass + best)) best = j;
            int category = best;
            if (coco_) {
                if (best == 2) category = 3;
                else if (best == 1 || best == 3 || best == 5 || best == 7) category = 4;
                else if (best != 0) continue;
            } else if (yolo11_) category = finalbossCategories[best];
            const float confidence = (yolo11_ ? 1.0f : at(4)) * at(firstClass + best);
            const float threshold = byteTracking_ && category == 0 ? 0.1f : 0.35f;
            if (!std::isfinite(confidence) || confidence < threshold) continue;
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
        for (int category = 0; category < static_cast<int>(boxes.size()); ++category) {
            std::vector<int> keep;
            const float threshold = byteTracking_ && category == 0 ? 0.1f : 0.35f;
            cv::dnn::NMSBoxes(boxes[category], scores[category], threshold, 0.45f, keep);
            for (int index : keep) selected.push_back({boxes[category][index], category, scores[category][index]});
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
    uint32_t trackID = 0;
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

struct PersonEvidence {
    cv::Rect box;
    std::array<const Detection*, 2> ppe;
    uint32_t trackID = 0;
};

struct FrameEvidence {
    std::vector<PersonEvidence> people;
    uint32_t compliant = 0;
    bool newlyConfirmed = false;
    std::array<bool, 2> confirmedMissing{};

    const char* violation() const {
        if (confirmedMissing[0] && confirmedMissing[1]) return "Missing hard hat and vest";
        return confirmedMissing[0] ? "Missing hard hat" : "Missing safety vest";
    }
};

std::vector<unsigned char> encodeEvidence(const cv::Mat& frame, const FrameEvidence& evidence) {
    cv::Mat image = frame.clone();
    const cv::Scalar teal(109, 105, 0), red(65, 44, 173);
    for (const auto& [person, ppe, trackID] : evidence.people) {
        if (ppe[1]) drawEvidenceBox(image, ppe[1]->box, "Safety vest", teal);
        if (ppe[0]) drawEvidenceBox(image, ppe[0]->box, "Hard hat", teal);
        const bool compliant = ppe[0] && ppe[1];
        const char* label = compliant ? "PPE compliant" : ppe[0] ? "Missing safety vest" :
            ppe[1] ? "Missing hard hat" : "Missing hard hat and vest";
        drawEvidenceBox(image, person, trackedLabel(label, trackID).c_str(), compliant ? teal : red);
    }
    std::vector<unsigned char> jpeg;
    if (!cv::imencode(".jpg", image, jpeg, {cv::IMWRITE_JPEG_QUALITY, 88}))
        throw std::runtime_error("incident snapshot JPEG encoding failed");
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

    events::DetectorObjects detectOnline(const cv::Mat& frame) {
        std::vector<unsigned char> jpeg;
        if (!cv::imencode(".jpg", frame, jpeg)) throw std::runtime_error("online detector JPEG encode failed");
        events::DetectorImage request;
        request.set_camera_id(camera_);
        request.set_jpeg(jpeg.data(), jpeg.size());
        grpc::ClientContext ctx;
        ctx.set_deadline(std::chrono::system_clock::now() + 10s);
        events::DetectorObjects result;
        auto status = stub_->DetectOnline(&ctx, request, &result);
        if (!status.ok()) throw std::runtime_error("online inference: " + status.error_message());
        return result;
    }

    void observe(const cv::Mat& image, const FrameEvidence& evidence, const events::DetectorObjects& objects = {}) {
        grpc::ClientContext context;
        context.set_deadline(std::chrono::system_clock::now() + 700ms);
        events::FrameObservation frame;
        frame.set_id(id());
        frame.set_camera_id(camera_);
        frame.set_timestamp_ms(timestamp());
        frame.set_workers(evidence.people.size());
        frame.set_compliant(evidence.compliant);
        std::vector<unsigned char> preview;
        try {
            if (cv::imencode(".jpg", image, preview, {cv::IMWRITE_JPEG_QUALITY, 65}) && preview.size() <= 512 * 1024) {
                frame.set_preview_jpeg(preview.data(), preview.size());
                *frame.mutable_objects() = objects.boxes();
                for (const auto& [person, ppe, trackID] : evidence.people) {
                    if (frame.people_size() == 200) break;
                    const auto bounds = person & cv::Rect(0, 0, image.cols, image.rows);
                    if (bounds.empty()) continue;
                    auto* box = frame.add_people();
                    box->set_x(bounds.x);
                    box->set_y(bounds.y);
                    box->set_width(bounds.width);
                    box->set_height(bounds.height);
                    box->set_hard_hat(ppe[0] != nullptr);
                    box->set_safety_vest(ppe[1] != nullptr);
                    box->set_track_id(trackID);
                }
            } else {
                std::osyncstream(std::cerr) << "worker " << camera_ << ": detection preview JPEG unavailable\n";
            }
        } catch (const cv::Exception& error) {
            std::osyncstream(std::cerr) << "worker " << camera_ << ": detection preview encode failed: "
                                        << error.what() << '\n';
        }
        events::Receipt receipt;
        const auto status = stub_->ObserveFrame(&context, frame, &receipt);
        if (!status.ok())
            std::osyncstream(std::cerr) << "worker " << camera_ << ": frame observation not recorded: "
                                        << status.error_message() << '\n';
    }
};

FrameEvidence assessFrame(const std::vector<Detection>& detections, std::vector<Track>& tracks,
                          Clock::time_point now, std::chrono::milliseconds interval) {
    FrameEvidence evidence;
    std::erase_if(tracks, [now, interval](const Track& track) { return now - track.seen > std::max(2500ms, interval * 3); });
    for (auto& track : tracks) track.matched = false;
    for (const auto& detection : detections) {
        if (detection.category != 0) continue;
        Track* best = nullptr;
        double score = 0.25;
        for (auto& track : tracks) {
            if (detection.trackID) {
                if (track.trackID == detection.trackID) { best = &track; break; }
                continue;
            }
            const double iou = overlap(track.box, detection.box);
            if (!track.matched && iou > score) { best = &track; score = iou; }
        }
        if (!best) best = &tracks.emplace_back(Track{detection.box, now});
        best->box = detection.box;
        best->seen = now;
        best->matched = true;
        best->trackID = detection.trackID;
        const std::array<const Detection*, 2> ppe{
            findPPE(detections, detection.box, 1), findPPE(detections, detection.box, 2),
        };
        evidence.people.push_back({detection.box, ppe, detection.trackID});
        for (int item = 0; item < 2; ++item) {
            if (ppe[item]) {
                best->missing[item] = 0;
                best->reported[item] = false;
                continue;
            }
            best->missing[item] = std::min(3, best->missing[item] + 1);
            if (best->missing[item] < 3) continue;
            evidence.confirmedMissing[item] = true;
            evidence.newlyConfirmed |= !best->reported[item];
            best->reported[item] = true;
        }
        if (ppe[0] && ppe[1]) ++evidence.compliant;
    }
    return evidence;
}

void checkEvidence() {
    const cv::Mat frame(240, 1000, CV_8UC3, cv::Scalar(28, 28, 28));
    std::vector<Detection> detections;
    for (int index = 0; index < 5; ++index)
        detections.push_back({{10 + index * 200, 50, 155, 150}, 0});
    detections.push_back({{25, 52, 35, 20}, 1});
    detections.push_back({{25, 96, 90, 45}, 2});
    std::vector<Track> tracks;
    const auto start = Clock::now();
    int snapshots = 0;
    for (int index = 0; index < 8; ++index) {
        const auto evidence = assessFrame(detections, tracks, start + index * 500ms, 500ms);
        if (evidence.people.size() != 5 || evidence.compliant != 1 || evidence.newlyConfirmed != (index == 2))
            throw std::runtime_error("evidence check: expected five people and one confirmed incident on frame three");
        if (!evidence.newlyConfirmed) continue;
        ++snapshots;
        if (!evidence.confirmedMissing[0] || !evidence.confirmedMissing[1])
            throw std::runtime_error("evidence check: grouped incident must include both missing PPE categories");
        const auto jpeg = cv::imdecode(encodeEvidence(frame, evidence), cv::IMREAD_COLOR);
        if (jpeg.size() != frame.size())
            throw std::runtime_error("evidence check: invalid full-frame JPEG");
        for (int person = 0; person < 5; ++person) {
            const auto pixel = jpeg.at<cv::Vec3b>(130, detections[person].box.x + detections[person].box.width - 1);
            const bool annotated = person == 0 ? pixel[0] > pixel[2] + 30 : pixel[2] > pixel[0] + 30;
            if (!annotated)
                throw std::runtime_error("evidence check: missing person annotation at index " + std::to_string(person));
        }
    }
    std::cout << "Evidence check passed: five people annotated in " << snapshots
              << " JPEG; unchanged violations did not repeat.\n";
}

const std::array<std::string, 6> toolNames{"Person","Hard hat","Safety vest","Car","Vehicle","Motion"};

std::vector<Detection> motionBoxes(const cv::Mat& frame, cv::Mat& previous) {
    cv::Mat gray, diff;
    cv::cvtColor(frame, gray, cv::COLOR_BGR2GRAY);
    cv::GaussianBlur(gray, gray, {9,9}, 0);
    if (!previous.empty()) cv::absdiff(gray, previous, diff);
    previous = gray;
    if (diff.empty()) return {};
    cv::threshold(diff, diff, 25, 255, cv::THRESH_BINARY);
    cv::dilate(diff, diff, cv::Mat(), {-1,-1}, 2);
    std::vector<std::vector<cv::Point>> contours;
    cv::findContours(diff, contours, cv::RETR_EXTERNAL, cv::CHAIN_APPROX_SIMPLE);
    std::vector<Detection> boxes;
    for (const auto& contour : contours)
        if (cv::contourArea(contour) >= frame.total() * 0.002)
            boxes.push_back({cv::boundingRect(contour), 5});
    return boxes;
}

events::DetectorObjects selectObjects(const std::vector<Detection>& detections, const std::string& tools) {
    events::DetectorObjects result;
    for (const auto& detection : detections) {
        auto label = toolNames.at(detection.category);
        if (label == "Car" && tools.find(",Car,") == std::string::npos) label = "Vehicle";
        if (tools.find("," + label + ",") == std::string::npos) continue;
        auto* box = result.add_boxes();
        box->set_track_id(detection.trackID);
        box->set_label(label);
        box->set_x(detection.box.x); box->set_y(detection.box.y);
        box->set_width(detection.box.width); box->set_height(detection.box.height);
        if (result.boxes_size() == 200) break;
    }
    return result;
}

void checkTools() {
    cv::Mat previous, still(200,200,CV_8UC3, cv::Scalar(0,0,0));
    if (!motionBoxes(still, previous).empty() || !motionBoxes(still, previous).empty())
        throw std::runtime_error("motion check: unexpected stationary detection");
    cv::rectangle(still,{20,20,60,60},{255,255,255},cv::FILLED);
    if (selectObjects(motionBoxes(still,previous),",Motion,").boxes_size() != 1)
        throw std::runtime_error("motion check: missing moving region");
    std::vector<Detection> fixture{{{2,3,10,10},0},{{20,30,10,10},3},{{40,50,10,10},4}};
    if (selectObjects(fixture,",Car,").boxes_size()!=1 || selectObjects(fixture,",Vehicle,").boxes_size()!=2
        || selectObjects(fixture,",Hard hat,").boxes_size()!=0)
        throw std::runtime_error("tool check: unexpected class mapping");
    std::cout << "Motion, Car and Vehicle tool checks passed\n";
}

void checkByteTrack() {
    BYTETracker tracker(10, 90);
    std::vector<Detection> detections{{{20, 20, 50, 100}, 0, .9f}, {{25, 22, 20, 15}, 1}};
    trackPeople(tracker, detections, {320, 240});
    if (detections.size() != 2 || detections[0].category != 1 || !detections[1].trackID)
        throw std::runtime_error("ByteTrack check: expected person ID and original helmet");
    const auto id = detections[1].trackID;
    detections = {{{22, 20, 50, 100}, 0, .2f}, {{220, 20, 50, 100}, 0, .2f}};
    trackPeople(tracker, detections, {320, 240});
    if (detections.size() != 1 || detections[0].trackID != id)
        throw std::runtime_error("ByteTrack check: low-confidence association did not preserve the person ID");
    detections.clear();
    trackPeople(tracker, detections, {320, 240});
    if (!detections.empty()) throw std::runtime_error("ByteTrack check: lost person should not be displayed");
    detections = {{{24, 20, 50, 100}, 0, .9f}};
    trackPeople(tracker, detections, {320, 240});
    if (detections.size() != 1 || detections[0].trackID != id)
        throw std::runtime_error("ByteTrack check: person was not recovered after a missing frame");
    if (selectObjects(detections, ",Person,").boxes(0).track_id() != id)
        throw std::runtime_error("ByteTrack check: overlay lost the person ID");
    std::cout << "ByteTrack check passed: low-confidence association and track recovery\n";
}

void process(Detector& detector, std::mutex& inference, Reporter& reporter,
             const std::string& stream, std::chrono::milliseconds interval, int maxRate) {
    Pipeline pipeline;
    open(pipeline, stream, maxRate);
    std::vector<Track> tracks;
    const auto format = setting("MODEL_FORMAT","yolox");
    const auto tools = "," + setting("DETECTION_TOOLS","Person,Hard hat,Safety vest") + ",";
    const bool personEnabled = tools.find(",Person,") != std::string::npos;
    const bool byteTracking = format == "yolo11-bytetrack";
    std::unique_ptr<BYTETracker> tracker;
    if (byteTracking && personEnabled) {
        const int sampleRate = static_cast<int>((999 + interval.count()) / interval.count());
        tracker = std::make_unique<BYTETracker>(sampleRate, 90);
    }
    const bool ppe = (format == "yolox" || format == "yolo11" || byteTracking) && personEnabled
        && tools.find(",Hard hat,") != std::string::npos && tools.find(",Safety vest,") != std::string::npos;
    cv::Mat previous;
    std::map<std::string, int> missingSamples;
    auto next = Clock::now(), nextObservation = next;
    while (!stopping) {
        const cv::Mat frame = readFrame(pipeline.sink);
        if (frame.empty()) throw std::runtime_error("stream stalled or ended; reconnecting");
        const auto now = Clock::now();
        if (now < next) continue;
        next = now + interval;
        std::vector<Detection> detections;
        events::DetectorObjects objects;
        if (format == "motion") detections = motionBoxes(frame, previous);
        else if (format == "online") objects = reporter.detectOnline(frame);
        else if (format != "monitor") {
            const std::lock_guard lock(inference);
            if (stopping) return;
            detections = detector.detect(frame);
        }
        if (tracker) trackPeople(*tracker, detections, frame.size());
        FrameEvidence evidence;
        if (ppe) evidence = assessFrame(detections, tracks, now, interval);
        else {
            if (format != "online") objects = selectObjects(detections, tools);
            std::vector<std::string> present, appeared;
            for (const auto& box : objects.boxes()) {
                if (std::find(present.begin(), present.end(), box.label()) != present.end()) continue;
                present.push_back(box.label());
                if (!missingSamples.contains(box.label()) || missingSamples[box.label()] >= 3)
                    appeared.push_back(box.label());
                missingSamples[box.label()] = 0;
            }
            for (auto& [label, count] : missingSamples)
                if (std::find(present.begin(), present.end(), label) == present.end()) count = std::min(3, count + 1);
            if (!appeared.empty()) {
                cv::Mat annotated = frame.clone();
                for (const auto& box : objects.boxes()) {
                    drawEvidenceBox(annotated, cv::Rect(box.x(),box.y(),box.width(),box.height()),
                                    trackedLabel(box.label(), box.track_id()).c_str(), {109,105,0});
                }
                std::vector<unsigned char> jpeg;
                std::sort(appeared.begin(), appeared.end());
                std::string event = appeared.front();
                for (size_t i = 1; i < appeared.size(); ++i) event += ", " + appeared[i];
                if (cv::imencode(".jpg", annotated, jpeg))
                    reporter.enqueue((event + " detected").c_str(), "Low", jpeg);
            }
        }
        if (evidence.newlyConfirmed)
            reporter.enqueue(evidence.violation(), evidence.confirmedMissing[0] ? "High" : "Medium",
                             encodeEvidence(frame, evidence));
        if (now >= nextObservation) {
            reporter.observe(frame, evidence, objects);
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
    static const std::regex unitID("(CCTV-[0-9]{6}|CH-[0-9a-f]{32})");
    std::vector<CameraInput> cameras;
    std::istringstream list(units);
    for (std::string id; std::getline(list, id, ',');) {
        if (!std::regex_match(id, unitID) || cameras.size() == 16 ||
            std::any_of(cameras.begin(), cameras.end(), [&](const auto& camera) { return camera.id == id; }))
            throw std::runtime_error("WORKER_UNIT_IDS must contain up to 16 distinct legacy Unit IDs or Registry stream IDs");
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
        if (argc == 2 && std::string(argv[1]) == "--check-evidence") {
            checkEvidence();
            checkTools();
            checkByteTrack();
            return EXIT_SUCCESS;
        }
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
