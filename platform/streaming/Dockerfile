FROM debian:bookworm-slim
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3-gi gir1.2-gstreamer-1.0 gir1.2-gst-plugins-base-1.0 \
    gstreamer1.0-plugins-good gstreamer1.0-plugins-bad gstreamer1.0-rtsp \
    && rm -rf /var/lib/apt/lists/*
WORKDIR /app
COPY unit_id.py gate.py publisher_auth.py ./
ENV GSETTINGS_BACKEND=memory
USER 10003:10003
ENTRYPOINT ["/usr/bin/python3", "-B", "-u", "gate.py"]
