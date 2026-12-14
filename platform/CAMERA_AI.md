# Camera detection and event snapshots

Sign in and open **Settings** from the sidebar. The **General** tab holds site, time zone and notification preferences. **Camera detection** holds the configuration shared by viewers of each camera.

1. The Owner or Admin creates the account under **Settings → Accounts**. Grant a User the **Settings** feature to configure their cameras, **Live view** to see the overlay, and **Incidents** to open snapshots.
2. The Owner selects the account under **Settings → Model permissions**, checks the approved models, and saves. Admin and User model grants start empty.
3. For a system-provisioned feed, the Owner opens **Camera detection**, selects the camera, and saves **Camera access**. A managed User's Admin can also see that camera. Inventory-only cameras need a provisioned stream before they produce frames.
4. Select the camera and model, check the desired tools, optionally set the sample interval, then select **Save detection**. Values from 100 to 5000 ms are supported. A blank interval uses the deployment setting for local inference or 5000 ms for online inference. Selecting **Detection off** or saving an empty tool selection stops detection. The monitoring process continues to observe the stream.
5. Use **Detection Overlay** for the latest sampled frame and labeled boxes. Open **Incidents → View snapshot** for the grouped event JPEG. Ordinary **Live view** shows the stream.

## Models and event behavior

| Model | Required input | Tools and events |
| --- | --- | --- |
| Motion | Camera stream | Local frame differencing identifies moving regions and produces Motion events. |
| YOLOX PPE | Three-class ONNX at `/models/ppe.onnx` | Person, Hard hat, Safety vest |
| Finalboss YOLO11m | Eight-class checkpoint exported to `/models/finalboss.onnx` with the repository's class order | Person, Hard hat, Safety vest |
| Object detector | Optional `models/objects.onnx`, raw YOLOv8/11 detection output with 80 COCO classes in standard order | Person, Car, Vehicle. Vehicle covers bicycles, motorcycles, cars, buses and trucks. When both vehicle tools are enabled, a car is labeled Car. |
| Online detector | Operator-configured HTTPS endpoint | The endpoint's declared tools that the account is permitted to use |

The repository's local models use ONNX Runtime. A privately trained export must match the chosen decoder, output shape and class order. For a new COCO-compatible artifact, place it in the mounted models directory, restart the backend and check the model catalog. PPE models with all three tools enabled use the existing missing-PPE tracking rule. A subset of tools produces positive detections for the selected classes. Generic events group the visible boxes into one JPEG when a class appears. A class becomes eligible for a new event after three consecutive samples without it. PPE compliance reports use the full PPE assessment.

Each camera has one configuration. The supervisor groups cameras with identical model, tools and sample interval to share local inference resources. Profiles refresh every five seconds. Revoking the configuring account's model grant suspends its inference. The online adapter also checks the active profile for each request. Camera configurations and grants survive a restart.

## Configure an online provider

Set the following in the deployment environment and recreate the backend. Configure only tools the service actually returns. Choosing an online detector sends sampled JPEGs from that CCTV to the configured endpoint.

```dotenv
DETECTOR_API_URL=https://detector.example.com/detect
DETECTOR_API_CLASSES=Person,Car,Vehicle
DETECTOR_API_KEY=
DETECTOR_API_HOST=
```

The adapter posts a multipart JPEG in the field `image`. It accepts a JSON object with a `predictions` array. Coordinates are integer pixel edges in the submitted image. An empty array means a successful frame with zero detections.

```json
{"predictions":[{"label":"car","x_min":40,"y_min":30,"x_max":200,"y_max":160}]}
```

A configured key uses Bearer authentication by default. For a compatible RapidAPI listing, set its gateway host in `DETECTOR_API_HOST` and its subscription key in `DETECTOR_API_KEY`. The backend sends the RapidAPI host and key headers. Listings with different image fields, response shapes or coordinate conventions require an adapter for that listing. HTTP errors, invalid predictions and timeouts are reported as inference failures. Keys stay in the backend environment.

## Repeatable verification

Run from the repository root using Docker with Linux containers, Compose v2, Python 3 and `models/finalboss.onnx`. The browser check additionally uses Node 22+ and a Chromium browser. The end-to-end test creates a uniquely named Compose project, random test credentials, a loopback port and an RTSP test pattern. It removes its containers and volumes after the run.

```powershell
docker compose -p siteguard build backend frontend worker
python -B -m unittest discover -s platform/worker -p test_supervise.py
docker run --rm siteguard-worker --check-evidence
$env:SITEGUARD_TEST_BROWSER = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
python -B platform/backend/check_camera_ai.py
```

The backend build runs Go authorization tests and a local HTTP provider fixture for multipart upload, credential headers, filtered boxes and invalid responses. The frontend build runs TypeScript and Vite. The worker checks grouped PPE evidence, motion and object tool filters. The integration test verifies role isolation, scoped model selection, settings save, RTSP ingestion, motion overlay, snapshot access and grant revocation. With the browser variable set it saves the profile from the Settings UI. Without it the integration check uses the HTTP API.

Expect `Camera AI passed` and, with Chromium, `Scoped camera settings passed in headless browser`. Physical camera accuracy, throughput with multiple real cameras, and the chosen paid provider require separate measurements.

## Inspect failures

```powershell
docker compose -p siteguard ps
docker compose -p siteguard logs --tail 100 frontend backend worker mediamtx
```

Use the frontend build output for TypeScript errors and the browser Network panel for camera settings responses. Inspect backend logs for `save_model_grants`, `camera_detection_permissions`, `worker_camera_profiles` or `online_detector`. Inspect worker logs for `operation=start_detection`, camera ID, stream stalls, or ONNX output shape errors. Inspect MediaMTX logs to confirm that a publisher is on the provisioned path. The integration check prints its own backend and worker logs on failure.
