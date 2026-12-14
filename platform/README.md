# SiteGuard platform

See [Platform roles and permissions](roles.md) for the Admin and User rules and their verification criteria.

See the [file-by-file code notes](../docs/code-notes/README.md) for the responsibilities and dependencies of each source and configuration file.

Use [Unit ID camera setup](streaming/README.md#unit-id-camera-setup) for authenticated outbound publishing. SiteGuard identifies the camera by its Unit ID.

နေ့စဉ်သုံးနည်းကို [Myanmar User Guide](#myanmar-user-guide) မှာ ကြည့်နိုင်ပါတယ်။

MediaMTX relays the camera to the React dashboard over HLS and to the C++20 worker over RTSP. The worker uses GStreamer for decoding, OpenCV for image preparation and PPE association, and ONNX Runtime for YOLOX or Finalboss YOLO11 inference. Go receives incident JPEGs and frame observations over gRPC. It stores incident metadata in PostgreSQL and JPEGs under `/events`. React reads `/api/v1` through the generated TypeScript client.

## Windows startup guide

**Unit ID နဲ့ ချိတ်မယ်ဆိုရင်** [Unit ID camera setup](streaming/README.md#unit-id-camera-setup) ကို သုံးပါ။ အောက်ကအဆင့်တွေက ရှိပြီးသား RTSP pull setup အတွက်ပါ။

### ၁။ Docker နဲ့ model စစ်ပါ

Docker Desktop ဖွင့်ပါ။ VS Code မှာ `PPE_Construction-main` folder ကိုဖွင့်ပြီး `compose.yaml` ရှိတဲ့ project root မှာ PowerShell Terminal ဖွင့်ပါ။

```powershell
docker version --format '{{.Server.Version}}'
Test-Path .env
Test-Path models/finalboss.onnx
```

Docker server version တစ်ခု ပေါ်ရပါမယ်။ Model အတွက် `True` ပြရပါမယ်။ Repo ကို စက်အသစ်မှာ clone လုပ်ထားရင် export လုပ်ထားတဲ့ `finalboss.onnx` ကို `models/` ထဲ ထည့်ပါ။

### ၂။ CCTV RTSP URL ထည့်ပါ

CCTV သို့မဟုတ် NVR ရဲ့ RTSP stream URL ရယူပါ။ စက်မှာ VLC ရှိရင် **Media → Open Network Stream** မှာ URL ထည့်ပြီး ပုံထွက်တာ စစ်နိုင်ပါတယ်။ Stream codec ရွေးနိုင်ရင် **H.264** ကို ရွေးပါ။

`.env` မရှိသေးရင် `Copy-Item .env.example .env` နဲ့ ကူးပြီး `POSTGRES_PASSWORD` အတွက် သီးသန့် password တစ်ခု ထည့်ပါ။ ရှိပြီးသား database volume အတွက် မူရင်း database password ကို ဆက်သုံးပါ။ Platform Admin account ကို ပထမဆုံးဖန်တီးဖို့ `PLATFORM_ADMIN_PASSWORD` မှာ 16–72 bytes ပါတဲ့ သီးသန့် password ထည့်ပါ။ Dashboard မှာ username `admin` နဲ့ ဝင်နိုင်ပါတယ်။ အောက်က RTSP URL က နမူနာပါ။

```dotenv
CAMERA_SOURCE='rtsp://USERNAME:PASSWORD@192.168.1.50:554/STREAM_PATH'
MODEL_FORMAT=yolo11
MODEL_PATH=/models/finalboss.onnx
INFERENCE_PROVIDER=CPU
```

Camera credentials ကို local `.env` ထဲမှာ ထားပါ။ RTSP URL ပါတဲ့ log ကို မျှဝေမယ်ဆိုရင် credentials ဖျောက်ပြီးမှ ပို့ပါ။

### ၃။ Project စပြီး dashboard ဖွင့်ပါ

```powershell
docker compose --profile inference config --quiet
docker compose --profile inference up --build -d
docker compose --profile inference ps
```

ပထမ build မှာ images နဲ့ dependencies download လုပ်တာကြောင့် အချိန်ယူနိုင်ပါတယ်။ Services တက်လာရင် [SiteGuard Dashboard](http://127.0.0.1:8080/) ဖွင့်ပါ။ ပုံမှန်အသုံးပြုချိန် React frontend ကို Docker ကပဲ serve လုပ်ပေးပါတယ်။

- [Live view](http://127.0.0.1:8080/#live) မှာ camera စာရင်းကနေ **Primary site camera** ကို ရွေးပြီး **Play** နှိပ်ပါ။
- [PPE Incidents](http://127.0.0.1:8080/#incidents) မှာ တကယ့် footage ကနေ ဖြစ်လာတဲ့ incident အချိန်၊ အမျိုးအစားနဲ့ **View snapshot** ကို စစ်ပါ။ Incident မရှိရင် list က အလွတ်ဖြစ်နိုင်ပါတယ်။

### ၄။ ပြဿနာရှာပါ

| တွေ့ရတဲ့အခြေအနေ | စစ်ရမယ့်အချက် |
| --- | --- |
| Docker engine error ပေါ်တယ် | Docker Desktop တက်ပြီး `docker version` မှာ Server section ပေါ်တာ စစ်ပါ။ |
| Dashboard ဖွင့်မရဘူး | `docker compose --profile inference ps` မှာ frontend၊ backend နဲ့ PostgreSQL တက်နေမနေ စစ်ပါ။ `DASHBOARD_PORT` ပြင်ထားရင် browser မှာ အဲဒီ port ကို သုံးပါ။ |
| Live video မပေါ်ဘူး | `docker compose logs --tail 40 mediamtx` ကြည့်ပြီး RTSP URL၊ channel၊ codec နဲ့ camera network ကို စစ်ပါ။ |
| Video ပေါ်ပြီး camera health Offline ဖြစ်နေတယ် | `docker compose --profile inference logs --tail 50 worker backend` နဲ့ model load error သို့မဟုတ် worker observation issue ရှိမရှိ စစ်ပါ။ |

### ၅။ ရပ်ပြီး ပြန်ဖွင့်ပါ

```powershell
docker compose --profile inference stop
```

ဒီ command က services တွေကို ရပ်ပြီး PostgreSQL data နဲ့ JPEG snapshot volumes ကို ထိန်းထားပါတယ်။ ပြန်ဖွင့်ချိန် `docker compose --profile inference up -d` သုံးပါ။ Source code ပြင်ပြီး image အသစ်လိုရင် `--build` ထည့်ပါ။

## Myanmar User Guide

SiteGuard က CCTV ကြည့်တာ၊ PPE ဖြစ်စဉ် စစ်ဆေးတာနဲ့ Safety report ထုတ်တာအတွက် သုံးတဲ့ platform ပါ။ Services မဖွင့်ရသေးရင် [Windows startup guide](#windows-startup-guide) အတိုင်း စပါ။ ပြီးရင် platform လည်ပတ်နေတဲ့ စက်ပေါ်က browser မှာ [SiteGuard Dashboard](http://127.0.0.1:8080/) ဖွင့်ပါ။

### CCTV ကြည့်ပြီး incident စစ်ဆေးခြင်း

1. **Overview** မှာ ယနေ့ PPE compliance၊ violations နဲ့ active camera အရေအတွက်ကို စစ်ပါ။ **Worker observations** က frame တွေထဲမှာ စစ်ဆေးတွေ့ရှိတဲ့ အကြိမ်ရေဖြစ်ပြီး လူတစ်ယောက်ကို ထပ်ရေတွက်နိုင်ပါတယ်။ Compliance မှာ `—` ပြရင် တွက်ချက်ဖို့ လုံလောက်တဲ့ observation မရှိသေးပါဘူး။
2. **Live view** မှာ စာရင်းကနေ camera ရွေးပြီး **Play** နှိပ်ပါ။ Camera ပုံပေါ်က ချဲ့ကြည့်ရန် ခလုတ်နဲ့ ပိုကြီးတဲ့မြင်ကွင်း ဖွင့်နိုင်ပါတယ်။ **Stream unavailable** ပေါ်လာရင် **Retry stream** နှိပ်ပါ။ Video ပေါ်ပြီး **Offline** ပြနေသေးရင် worker က observation မပို့နိုင်တာ ဖြစ်နိုင်ပါတယ်။
3. **PPE Incidents** မှာ **Open** ကို ရွေးပါ။ **Search incidents** နဲ့ camera အမည်၊ incident ID သို့မဟုတ် ဖြစ်စဉ်အမျိုးအစား ရှာနိုင်ပါတယ်။ **View snapshot** မှာ camera၊ အချိန်နဲ့ severity ကို ပုံနဲ့အတူ ကြည့်ပါ။ Worker အသစ်နဲ့ ဖမ်းယူတဲ့ snapshot တွေမှာ PPE မပြည့်စုံတဲ့ လူကို အနီရောင်၊ တွေ့တဲ့ PPE ကို စိမ်းပြာရောင် box နဲ့ အမှတ်အသားပြထားပါတယ်။
4. ဖြစ်စဉ်ကို စစ်ဆေးပြီး လိုအပ်တာ ဆောင်ရွက်ပြီးရင် **Resolve** နှိပ်ပါ။ ပြန်စစ်ရန် လိုလာရင် **Resolved** filter ကနေ အဲဒီ record ကို ရှာပြီး **Reopen** နှိပ်ပါ။

### Report ထုတ်ခြင်း

**Reports** ကို သွားပြီး **Last 7 days**, **Last 14 days** သို့မဟုတ် **Last 30 days** ရွေးပါ။ **Export CSV** နှိပ်ပြီး နေ့စဉ် compliance၊ violations နဲ့ worker observations ကို CSV အဖြစ် သိမ်းနိုင်ပါတယ်။

### Camera၊ model နဲ့ notification settings

| စာမျက်နှာ | အသုံးပြုပုံ |
| --- | --- |
| **Cameras** | Camera inventory၊ zone၊ status နဲ့ assigned model ကို ကြည့်ပါ။ **Add camera** က inventory record ထည့်တာဖြစ်ပြီး live stream ချိတ်ဖို့ deployment configuration လိုပါတယ်။ လက်ရှိ primary camera ရဲ့ RTSP URL ကို root `.env` ထဲက `CAMERA_SOURCE` မှာ သတ်မှတ်ပါတယ်။ |
| **AI models** | Review permitted models and their detection classes. Configure each camera in **Settings → Camera detection**. [Camera AI guide](CAMERA_AI.md) |
| **Settings** | **Site** မှာ site name နဲ့ time zone ပြင်ပါ။ မြန်မာအချိန်အတွက် **Asia/Yangon** ရွေးပါ။ **Notifications** မှာ PPE incident နဲ့ camera offline alerts ကို သတ်မှတ်ပြီး **Save changes** နှိပ်ပါ။ |
| **Account settings** | Sidebar အောက်က account menu မှာ ဖွင့်ပါ။ Password ပြောင်းပြီးရင် password အသစ်နဲ့ ပြန်ဝင်ပါ။ |

**Retry connection** ပေါ်လာရင် backend ချိတ်ဆက်မှု ပြန်စမ်းနိုင်ပါတယ်။ Dashboard သို့မဟုတ် camera ပြဿနာ ဆက်ရှိရင် [Windows startup guide ရဲ့ ပြဿနာရှာရန် အဆင့်](#windows-startup-guide) ကို ကြည့်ပါ။

## Dashboard verification

With Docker and the current Platform stack running, use the same Compose files and environment files as the active deployment. For the direct LAN RTMP setup:

```powershell
$lan = @('--env-file', '.env', '--env-file', 'enterprise/.env', '-f', 'compose.yaml', '-f', 'compose.unit-id.yaml', '-f', 'compose.enterprise-ingress.yaml', '-f', 'compose.lan-rtmp-ingress.yaml', '--profile', 'inference')
docker compose @lan up --build -d --no-deps frontend
docker compose @lan logs --tail 80 frontend backend mediamtx
```

Sign in at the configured dashboard address without a URL hash. Expect **Live view** with a searchable camera list and one selected feed. Search by camera ID, clear the search, and select a camera. Verify that only the selected feed is shown, and press **Play** when a publisher is connected. Use the **Camera grid** button to show all matching cameras, then select a camera to return to one feed. Open **Incidents** and **Reports** to verify the existing views. At a narrow browser width, open the navigation menu and select a page. Verify that an Owner can open **Accounts** and that a User cannot.

Use the browser Network tab for dashboard API or HLS errors. Check `frontend` for proxy failures, `backend` for sign-in or dashboard errors, and `mediamtx` for unavailable HLS streams.

## Run on Ubuntu

### Verify Detection Overlay

With Docker Compose, Python and `models/finalboss.onnx`, run from the repository root:

```sh
python -B enterprise/tests/check_direct_ingress.py --streams 1 --duration 10 --scene --overlay --transport rtsp --build
```

If the local `siteguard-enterprise-dashboard` image is already available, add `--reuse-registry-dashboard` to reuse it while still rebuilding SiteGuard.

Expect the preview JPEG and person boxes, HLS segment, and incident snapshot checks to pass. In the Dashboard, sign in with Live view access and open **Detection Overlay**. Select a camera, toggle Detection boxes and PPE labels, then enable and resize the Safe Zone. The preview refreshes with the worker's five-second observations. The Safe Zone is a visual reference saved in this browser per account and camera. Changes to the zone leave PPE detection and incident rules as configured.

Use the test's isolated project name in `docker compose -p TEST_PROJECT -f compose.yaml logs --tail 80 worker backend frontend`. Look for worker preview encoding errors, backend `detection_preview` validation or access errors, and the browser Network entry for `GET /api/v1/cameras/{id}/detections`.

### Verify grouped PPE snapshots

The worker waits for three observations of a missing PPE item on a tracked person. On a frame that confirms a new violation, it creates one incident and one full-frame JPEG per camera. The JPEG marks every detected person, including people wearing both PPE items. A continuing violation on the same track stays suppressed until the PPE is seen again or the track expires. Newly confirmed violations on later frames can produce another incident. The incident list and daily totals count incident records.

Run from the repository root with Docker Engine or Docker Desktop, Compose and Python. The integrated check also needs the exported model at `models/finalboss.onnx`.

```sh
docker compose --profile inference build worker
docker compose --profile inference run --rm --no-deps --entrypoint siteguard-worker worker --check-evidence
python -B enterprise/tests/check_direct_ingress.py --streams 1 --duration 10 --scene --transport srt --build
```

Expect the worker check to report five annotated people in one JPEG after eight sample frames with unchanged detections. The integrated test expects an authorized feed, fresh worker observations, HLS media and a PPE incident JPEG. The test prints an isolated platform project name. In the following command, replace `TEST_PROJECT` with that name.

```sh
docker compose -p TEST_PROJECT -f compose.yaml logs --tail 80 worker backend mediamtx frontend
```

Inspect `worker` for an evidence-check assertion or JPEG encoding error, `backend` for incident ingestion or image storage, and `mediamtx` and `frontend` for live view.

### Start SiteGuard

Use Docker Engine with the Compose plugin, or replace `docker compose` with `podman compose` on a host with a Compose provider. Start at the repository root.

1. Copy `.env.example` to `.env` and fill in `POSTGRES_PASSWORD` locally. Use `CAMERA_SOURCE` for the camera's RTSP source. Leave it as `publisher` to publish a test clip to MediaMTX locally.
2. Start the platform with `docker compose up --build -d`.
3. Open `http://127.0.0.1:8080`. The MediaMTX stream is available under Live view once an HLS-compatible source connects.
4. Place a compatible trained artifact at `models/ppe.onnx` and start inference with `docker compose --profile inference up --build -d`.
5. Review `docker compose logs -f worker backend mediamtx` and open **PPE Incidents** to inspect event snapshots.

For a new deployment that starts with the exported `models/finalboss.onnx` checkpoint, set the following in the root `.env` before starting the inference profile. For an existing deployment, sign in as Admin and select the model from **AI models**.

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
