cmake_minimum_required(VERSION 3.22)
project(siteguard_worker LANGUAGES CXX)
set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
find_package(PkgConfig REQUIRED)
pkg_check_modules(GST REQUIRED IMPORTED_TARGET gstreamer-app-1.0 gstreamer-video-1.0)
find_package(OpenCV REQUIRED COMPONENTS core imgproc imgcodecs dnn)
find_package(Eigen3 REQUIRED NO_MODULE)
find_package(Protobuf REQUIRED)
find_package(gRPC CONFIG REQUIRED)
find_path(ORT_INCLUDE onnxruntime_cxx_api.h HINTS "$ENV{ORT_ROOT}/include" REQUIRED)
find_library(ORT_LIBRARY onnxruntime HINTS "$ENV{ORT_ROOT}/lib" REQUIRED)
get_filename_component(PROTO_DIR "${CMAKE_CURRENT_SOURCE_DIR}/../proto" ABSOLUTE)
add_custom_command(
  OUTPUT incident.pb.cc incident.pb.h incident.grpc.pb.cc incident.grpc.pb.h
  COMMAND protobuf::protoc -I "${PROTO_DIR}" --cpp_out=. --grpc_out=.
          --plugin=protoc-gen-grpc=$<TARGET_FILE:gRPC::grpc_cpp_plugin> "${PROTO_DIR}/incident.proto"
  DEPENDS "${PROTO_DIR}/incident.proto" VERBATIM
)
add_executable(siteguard-worker main.cpp incident.pb.cc incident.grpc.pb.cc)
add_library(bytetrack STATIC
  third_party/bytetrack/src/BYTETracker.cpp
  third_party/bytetrack/src/STrack.cpp
  third_party/bytetrack/src/kalmanFilter.cpp
  third_party/bytetrack/src/lapjv.cpp
  third_party/bytetrack/src/utils.cpp)
target_include_directories(bytetrack SYSTEM PUBLIC third_party/bytetrack/include ${OpenCV_INCLUDE_DIRS})
target_link_libraries(bytetrack PUBLIC Eigen3::Eigen ${OpenCV_LIBS})
target_include_directories(siteguard-worker PRIVATE "${CMAKE_CURRENT_BINARY_DIR}" "${ORT_INCLUDE}" ${OpenCV_INCLUDE_DIRS})
target_link_libraries(siteguard-worker PRIVATE PkgConfig::GST bytetrack ${OpenCV_LIBS} "${ORT_LIBRARY}" gRPC::grpc++ protobuf::libprotobuf)
target_compile_options(siteguard-worker PRIVATE -Wall -Wextra -Wpedantic)
