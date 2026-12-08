# SiteGuard Enterprise

This is a separate FastAPI, Next.js, and PostgreSQL application for the requirements in the Enterprise specification. The first milestone provides administrator sign-in, persistent Unit ID registration, and an internal publisher credential check. Cameras are registered by Unit ID and name.

## Launch on Windows

From the repository root, copy `enterprise/.env.example` to `enterprise/.env`. Set a database password, an administrator password of at least 16 characters, and a separate random ingress token of at least 32 characters. The administrator password initializes a new database. Editing the environment file will not rotate an existing account password.

```powershell
docker compose --env-file enterprise/.env -f enterprise/compose.yaml up --build -d
```

Open [SiteGuard Enterprise](http://127.0.0.1:8180/). Sign in, register a camera such as `CCTV-000001`, and save the generated publisher password in your device credential store. The password is displayed at registration and stored as a hash.

## Implementation status

The database and FastAPI are internal to this Compose network. The dashboard publishes on loopback and proxies `/api/v1`. The Enterprise ingress overlay authenticates each RTSP publisher using the device's registry-issued Unit ID and password and requires the RTSP path to match. Registry mode accepts standard H.264. If the camera supports embedded Unit ID verification, set `UNIT_IDENTITY_MODE=sei` to require matching H.264 SEI as well.

The overlay uses the existing SiteGuard dashboard and inference worker for live view, events, and snapshots. It accepts up to 16 configured Unit IDs. The worker loads one model and shares it across the configured camera inputs. Each input maintains its own stream, tracking state, and incident reporter. Enterprise dashboard media and event integration, retention, and physical firmware validation remain separate work.

## Enterprise registry with SiteGuard RTSP ingress

Start Enterprise using the Windows command above. Register each camera and use its generated publisher password on the device. Set `UNIT_ID` and `UNIT_PUBLISH_BIND` in the root `.env` and configure the inference model there. For multiple cameras, set `UNIT_IDS` to a comma-separated list such as `CCTV-000001,CCTV-000002`. The overlay reads the registry service token from `enterprise/.env`.

Configure the device to publish H.264 over RTSP/TCP to `rtsp://CCTV-000001:PASSWORD@SITEGUARD_HOST:8554/CCTV-000001`. Use a DNS hostname the camera can resolve if you want to avoid entering the server IP on each camera. SiteGuard uses the registry Unit ID as camera identity, and the camera IP does not need to be entered in the Platform configuration. Stock firmware must support outbound RTSP publishing and configurable credentials and destination. Use a trusted camera network for RTSP; avoid sharing publisher URLs or raw logs that contain credentials.

```powershell
python -B -m unittest discover -s platform/streaming -p 'test_*.py'
$stack = @('--env-file', '.env', '--env-file', 'enterprise/.env', '-f', 'compose.yaml', '-f', 'compose.unit-id.yaml', '-f', 'compose.enterprise-ingress.yaml', '--profile', 'inference')
docker compose @stack config --quiet
docker compose @stack up --build -d
docker compose @stack ps
docker compose @stack logs --tail 80 unit-ingress unit-gate mediamtx worker backend
docker compose --env-file enterprise/.env -f enterprise/compose.yaml logs --tail 80 api db
```

The unit tests cover the registry request contract, invalid credentials, and an unreachable registry. For the deployment check, try an incorrect password and then a URL path that differs from the publisher username. Both attempts should receive RTSP 401. Publish again with matching credentials and path. Expect the gate to log `verified, forwarding video` and the SiteGuard dashboard on port 8080 to play the stream. For `sei` mode, also check that mismatched embedded metadata prevents forwarding.

On the physical camera, record its model and firmware version and verify outbound RTSP over TCP. If using `sei` mode, verify embedded metadata on keyframes. Use a controlled scene with a visible missing helmet or vest. Check Live Monitoring, the resulting PPE incident, and the annotated JPEG for the same camera. Inspect `unit-ingress` and `unit-gate` for authentication or metadata failures, `mediamtx` for approved stream delivery, `worker` for inference, and `backend` for incident ingestion and snapshot storage.

Run the full synthetic ingress and inference check from the repository root with Docker Desktop running and `models/finalboss.onnx` present:

```powershell
python -B -m unittest discover -s platform/worker -p 'test_*.py'
python -B enterprise/tests/check_direct_ingress.py --streams 16 --duration 30 --build
python -B enterprise/tests/check_direct_ingress.py --streams 1 --scene --build
```

The check creates isolated Enterprise and SiteGuard projects, registers 16 test cameras, expects RTSP 401 for wrong passwords and paths, and publishes 16 simultaneous H.264 test streams at 640×360 and 10 FPS. Expect every Unit ID to produce fresh inference observations during the verification window. The `--scene` run publishes a cropped construction test image for the first camera and checks its HLS playlist and PPE incident JPEG. The script reports observations per camera and a Docker CPU/memory snapshot. It stops its services and retains the logs. Use the printed project names with `docker logs <project>-unit-gate-1`, `docker logs <project>-worker-1`, or `docker logs <registry-project>-api-1`. Repeat with site camera streams and the intended operating load before claiming field capacity.

### Repeatable pilot checks

With Docker Desktop running, use an isolated MediaMTX relay to verify that 16 concurrent synthetic streams preserve distinct Unit IDs:

```powershell
python -B platform/streaming/check_relay.py --streams 16
```

Expect 16 lines ending with `SEI preserved through MediaMTX and wrong binding rejected`. If a path fails, the command reports the failing Docker operation. This exercise uses 64×64 streams and covers RTSP transport and SEI parsing. Full capacity validation requires the Enterprise registry, ingress gates, and inference assignments for all 16 feeds.

After a physical or approved test feed is online, run the application check against the dashboard address and configured camera ID:

```powershell
python -B platform/backend/check_camera.py CCTV-000001 --url http://127.0.0.1:8080/
docker compose @stack logs --tail 80 unit-ingress unit-gate mediamtx worker backend frontend
```

Enter a Platform password and wait for the HLS confirmation before showing the controlled PPE test scene. Expect a fresh incident for that camera and a JPEG response. Confirm moving video in **Live Monitoring** and visible boxes in **View snapshot**. Use the failing stage printed by the script to select component logs. For the physical firmware check, record the camera model and firmware version as well as whether the hardware can publish RTSP and attach Unit ID SEI without an external encoder.

To exercise the SiteGuard video and inference path without the physical camera, start an isolated project with a Platform admin password in `.env` and `models/finalboss.onnx` present:

```powershell
$env:CAMERA_SOURCE = 'publisher'
$env:DASHBOARD_BIND = '127.0.0.1'
$env:DASHBOARD_PORT = '8082'
$env:RTSP_PORT = '8557'
$env:CAMERA_ID = 'PILOT-FIXTURE'
$env:MODEL_FORMAT = 'yolo11'
$env:MODEL_PATH = '/models/finalboss.onnx'
docker compose -p siteguard-pilot --profile inference up --build -d postgres backend mediamtx frontend worker
$fixture = (Resolve-Path 'frontend/dashboard/public/feed/north-gate.jpg').Path
docker run --rm -d --name siteguard-pilot-publisher --network siteguard-pilot_default --mount "type=bind,source=$fixture,target=/pilot.jpg,readonly" --entrypoint ffmpeg bluenviron/mediamtx:1.12.3-ffmpeg -loglevel error -re -loop 1 -framerate 10 -i /pilot.jpg -vf "crop=490:194:150:470,scale=980:388,drawbox=color=black:t=fill:w=iw:h=ih:enable='lt(t,22)'" -t 80 -c:v libx264 -pix_fmt yuv420p -g 10 -tune zerolatency -f rtsp -rtsp_transport tcp rtsp://mediamtx:8554/site
Start-Sleep -Seconds 6
python -B platform/backend/check_camera.py PILOT-FIXTURE --url http://127.0.0.1:8082/ --timeout 50
docker compose -p siteguard-pilot --profile inference logs --tail 80 mediamtx worker backend frontend
docker compose -p siteguard-pilot --profile inference stop
```

Enter the password promptly so the checker starts while the fixture is still blank. The test image replaces the blank frame after 22 seconds and lets the checker look for a fresh incident. Verify the detection box visually. This looped image exercises delivery and annotation. Use moving physical footage to assess detection accuracy.

## Verification

After building the containers, run `python enterprise/tests/check_registry.py` from the repository root. It uses a disposable Compose project and database to check access control, device credentials, duplicate IDs, session revocation, and persistence after restart.

See [API and database](backend/README.md) and [dashboard](frontend/README.md) for module details.
