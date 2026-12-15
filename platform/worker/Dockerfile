FROM ubuntu:24.04 AS build
ARG TARGETARCH
ARG ORT_VERSION=1.22.0
ARG ORT_SHA256=d571e63a2329baacb713f441e65ad75284de354db6e1ac435fe4bebbb417986a
ARG ORT_ARCHIVE_URL
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl unzip g++ cmake pkg-config \
  libopencv-dev libgstreamer1.0-dev libgstreamer-plugins-base1.0-dev libprotobuf-dev protobuf-compiler \
  libgrpc++-dev protobuf-compiler-grpc && rm -rf /var/lib/apt/lists/*
RUN mkdir -p /opt/ort/include /opt/ort/lib \
 && case "${TARGETARCH:-$(dpkg --print-architecture)}" in amd64) arch=x64;; arm64) arch=arm64;; *) exit 1;; esac \
 && if [ -n "$ORT_ARCHIVE_URL" ]; then \
      curl --retry 4 --retry-all-errors -fsSL "$ORT_ARCHIVE_URL" -o /tmp/ort.tgz \
      && tar xzf /tmp/ort.tgz --strip-components=1 -C /opt/ort && rm /tmp/ort.tgz; \
    else \
      curl --retry 4 --retry-all-errors -fsSL "https://api.nuget.org/v3-flatcontainer/microsoft.ml.onnxruntime/${ORT_VERSION}/microsoft.ml.onnxruntime.${ORT_VERSION}.nupkg" -o /tmp/ort.nupkg \
      && echo "$ORT_SHA256  /tmp/ort.nupkg" | sha256sum -c - \
      && unzip -j /tmp/ort.nupkg 'build/native/include/*.h' -d /opt/ort/include \
      && unzip -j /tmp/ort.nupkg "runtimes/linux-${arch}/native/libonnxruntime*.so" -d /opt/ort/lib \
      && ln -s libonnxruntime.so /opt/ort/lib/libonnxruntime.so.1 && rm /tmp/ort.nupkg; \
    fi
ENV ORT_ROOT=/opt/ort
RUN apt-get update && apt-get install -y --no-install-recommends make libeigen3-dev && rm -rf /var/lib/apt/lists/*
WORKDIR /src
COPY proto/ ./proto/
COPY worker/ ./worker/
RUN cmake -S worker -B build -DCMAKE_BUILD_TYPE=Release && cmake --build build -j2

FROM ubuntu:24.04
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates python3 \
  libopencv-core406t64 libopencv-imgproc406t64 libopencv-imgcodecs406t64 libopencv-dnn406t64 \
  libgstreamer1.0-0 libgstreamer-plugins-base1.0-0 gstreamer1.0-plugins-base gstreamer1.0-plugins-good \
  gstreamer1.0-plugins-bad gstreamer1.0-libav libgrpc++1.51t64 libprotobuf32t64 && rm -rf /var/lib/apt/lists/*
COPY --from=build /opt/ort/lib/ /opt/ort/lib/
COPY --from=build /src/build/siteguard-worker /usr/local/bin/
COPY worker/supervise.py /usr/local/bin/siteguard-supervise.py
COPY worker/third_party/bytetrack/LICENSE /usr/share/doc/siteguard-worker/ByteTrack-LICENSE
ENV LD_LIBRARY_PATH=/opt/ort/lib
ENV GSETTINGS_BACKEND=memory
USER 10002:10002
ENTRYPOINT ["python3", "-B", "/usr/local/bin/siteguard-supervise.py"]
