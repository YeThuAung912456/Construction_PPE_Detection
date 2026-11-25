# SiteGuard platform

See the [file-by-file code notes](../docs/code-notes/README.md) for the responsibilities and dependencies of each source and configuration file.

See the [CCTV Unit ID proof of concept](streaming/README.md) for offline H.264 metadata validation and the remaining live-ingress checks.

MediaMTX relays the camera to the React dashboard over HLS and to the C++20 worker over RTSP. The worker uses GStreamer for decoding, OpenCV for image preparation and PPE association, and ONNX Runtime for YOLOX inference. Go receives incident JPEGs and frame observations over gRPC. It stores incident metadata in PostgreSQL and JPEGs under `/events`. React reads `/api/v1` through the generated TypeScript client.

## Run on Ubuntu

Use Docker Engine with the Compose plugin, or replace `docker compose` with `podman compose` on a host with a Compose provider. Start at the repository root.

1. Copy `.env.example` to `.env` and fill in `POSTGRES_PASSWORD` locally. Use `CAMERA_SOURCE` for the camera's RTSP source. Leave it as `publisher` to publish a test clip to MediaMTX locally.
2. Start the platform with `docker compose up --build -d`.
3. Open `http://127.0.0.1:8080`. The MediaMTX stream is available under Live Monitoring once an HLS-compatible source connects.
4. Place a compatible trained artifact at `models/ppe.onnx` and start inference with `docker compose --profile inference up --build -d`.
5. Review `docker compose logs -f worker backend mediamtx` and open **PPE Incidents** to inspect event snapshots.

To run the exported `models/finalboss.onnx` checkpoint instead, set the following in the root `.env` before starting the inference profile.

```dotenv
MODEL_FORMAT=yolo11
MODEL_PATH=/models/finalboss.onnx
```

This format uses the eight-class YOLO11 detection export of the original checkpoint. The worker maps the six helmet colors to hard hat and uses the existing person and vest rules. To verify a selected model without connecting to a stream or writing incidents, run `docker compose --profile inference run --rm --no-deps worker --check-model`. Build the worker image first with `docker compose --profile inference build worker`.

The Docker worker loaded and ran both `finalboss.onnx` and a decoded YOLOX fixture. A separate Compose test published a blank RTSP stream, verified the HLS playlist, and observed the worker mark the camera online through Go and PostgreSQL. Detection accuracy still needs validation with footage from the target camera.

For a test clip, publish H.264 from the Ubuntu host. This command loops the input.

```sh
ffmpeg -re -stream_loop -1 -i sample.mp4 -an -c:v libx264 -pix_fmt yuv420p \
  -f rtsp -rtsp_transport tcp rtsp://127.0.0.1:8554/site
```

The included deployment connects one source on MediaMTX's `site` path. The dashboard's camera inventory can hold additional records. Attach additional streams through deployment configuration before using them for inference. Camera health uses worker observations, so a feed can play while the worker is offline. Compliance uses sampled worker observations and represents repeated sightings over time. Tracking associates PPE by position and reports each missing item after three consecutive samples on a track.

Dashboard, RTSP publishing, Prometheus, and Alertmanager bind to loopback by default. Keep this deployment on a trusted host or place the dashboard and media routes behind an authenticated TLS proxy before exposing them. Internal gRPC is plaintext on the container network. Alertmanager receives backend and camera health alerts at `http://127.0.0.1:9093`. Add a receiver to `deploy/alertmanager.yml` for external notifications.

PostgreSQL and snapshots use named volumes. To use NFS, mount it on the Ubuntu host and override the backend's `/events` mount with that directory. Give container UID/GID 10001 write access. Back up the database and event directory together. Incident retries reuse their event ID. The worker holds up to 128 unsent incidents in memory and loses the queue on restart.

## Train and export

Use a YOLOX Python environment with PyTorch, ONNX, and the dependencies documented upstream. Prepare a COCO dataset with `train2017/`, `val2017/`, and `annotations/`. In both annotation files, category-ID order must be `person`, `hard hat`, `safety vest`. The existing `models/finalboss.pt` is an Ultralytics checkpoint for the legacy application. Train or supply the three-class YOLOX model separately.

Run these commands from the YOLOX checkout. Use absolute paths in the environment variables, and set batch size for the training host.

```sh
export SITEGUARD=/path/to/Construction_PPE_Detection
export PPE_DATASET=/path/to/coco-ppe
python tools/train.py -f "$SITEGUARD/platform/training/ppe_exp.py" -d 1 -b 8
python tools/export_onnx.py -f "$SITEGUARD/platform/training/ppe_exp.py" \
  -c YOLOX_outputs/siteguard_yolox_s/best_ckpt.pth \
  --output-name "$SITEGUARD/models/ppe.onnx" --no-onnxsim
```

The worker expects one float32 BGR batch with NCHW layout and a YOLOX output of `[1, anchors, 8]`. The default export leaves box decoding to the worker. If you export with `--decode_in_inference`, set `YOLOX_DECODED=true` on deployment. [YOLOX export options](https://github.com/Megvii-BaseDetection/YOLOX/blob/main/tools/export_onnx.py)

The worker image uses native headers and libraries from Microsoft's ONNX Runtime CPU package on NuGet. For OpenVINO, provide an architecture-matched ONNX Runtime 1.22 C++ SDK archive with the OpenVINO execution provider and its runtime dependencies under the archive's `lib/`. Set `ORT_ARCHIVE_URL` to that archive, `INFERENCE_PROVIDER=OpenVINO`, and `OPENVINO_DEVICE` to the intended device. Rebuild the worker. Accelerator devices additionally require host device access and compatible drivers. [ONNX Runtime OpenVINO provider](https://onnxruntime.ai/docs/execution-providers/OpenVINO-ExecutionProvider.html)

## Contracts

- Browser API contract in [openapi.mock.json](../frontend/dashboard/openapi.mock.json). The React project runs in demo mode outside the Compose build unless `VITE_DATA_MODE=api` is set.
- Worker ingestion contract in [incident.proto](proto/incident.proto). Both image builds generate their own language bindings from this file.
- The Go dashboard returns the latest 500 incidents and 30 calendar days of aggregate observations. The legacy Python backend and its SQLite data are separate from this deployment.
