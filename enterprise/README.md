# SiteGuard Enterprise

This is a separate FastAPI, Next.js, and PostgreSQL application for the requirements in the Enterprise specification. The first milestone provides administrator sign-in, persistent Unit ID registration, and an internal publisher credential check. Cameras are registered by Unit ID and name.

## Launch on Windows

From the repository root, copy `enterprise/.env.example` to `enterprise/.env`. Set a database password, an administrator password of at least 16 characters, and a separate random ingress token of at least 32 characters. The administrator password initializes a new database. Editing the environment file will not rotate an existing account password.

```powershell
docker compose --env-file enterprise/.env -f enterprise/compose.yaml up --build -d
```

Open [SiteGuard Enterprise](http://127.0.0.1:8180/). Sign in, register a camera such as `CCTV-000001`, and save the generated publisher password in your device credential store. The password is displayed at registration and stored as a hash.

### CCTV setup and password rotation

Register a new Unit ID or select **Generate new** for an existing camera and confirm the rotation. **CCTV setup** shows the Unit ID and its new publisher password. Set **RTMP server address** to the ingress address reachable from the camera, such as `rtmp://192.0.2.10:1935` for LAN or your configured `rtmps://` endpoint for WAN. You can prefill this field by setting `ENTERPRISE_RTMP_ORIGIN` in `enterprise/.env` and rerunning the Compose command above. Paste **CCTV Custom Address** into the camera's RTMP Custom Address field. Save the generated credentials before leaving the page. The Registry stores a hash and does not write the generated password or URL to `.env`. The previous password stops authenticating on the next publish connection after rotation.

Prerequisites for verification are Docker Desktop, a working Python 3 installation, Node.js, and the Enterprise images built with the command above. From the repository root, run:

```powershell
node enterprise/frontend/check-publisher.mjs
python -B enterprise/tests/check_registry.py
```

Expect the URL check to pass for RTMP, RTMPS and escaped values. The disposable Registry check verifies login, rotation authorization, rejection of the old password, and acceptance of the replacement after restart. To verify the UI, sign in to a test Registry, register an unused Unit ID, and check that **CCTV Custom Address** contains its Unit ID and publisher password after setting the server address. Select **Generate new**, confirm, and check that the URL has a new password for the same Unit ID.

For API failures, run `docker compose --env-file enterprise/.env -f enterprise/compose.yaml logs --tail 50 api db`. Rotation database errors include the operation, Unit ID, and SQLSTATE when available. For UI failures, check the browser Network panel for the status of `POST /api/v1/devices/<unit-id>/publisher-password` and run `docker compose --env-file enterprise/.env -f enterprise/compose.yaml logs --tail 50 dashboard`. The response contains a credential. Share only the status and redact the password and URL.

## Implementation status

See the [device-initiated Unit ID integration guide](UNIT_ID_INTEGRATION.md) for scoped device and NVR channel provisioning, protocol evidence, migration, and UAT procedures.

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

## Direct cable or trusted LAN with RTMP

For an isolated camera-to-PC connection, use the PC's camera-facing IPv4 address for `UNIT_PUBLISH_BIND`. On Windows, run `Find-NetRoute -RemoteIPAddress <camera-ip>` to identify it. The dashboard's Wi-Fi address can differ from the Ethernet address that the camera can reach. Register the camera Unit ID in Enterprise before setting its destination.

```powershell
$lan = @('--env-file', '.env', '--env-file', 'enterprise/.env', '-f', 'compose.yaml', '-f', 'compose.unit-id.yaml', '-f', 'compose.enterprise-ingress.yaml', '-f', 'compose.lan-rtmp-ingress.yaml', '--profile', 'inference')
docker compose @lan config --quiet
docker compose @lan up --build -d
docker compose @lan port unit-ingress 1935
docker compose @lan logs --tail 80 unit-ingress unit-gate mediamtx worker backend frontend
```

In the Dahua RTMP settings, select **Enable** and **Custom**, use an H.264 stream, and set the full destination:

```text
rtmp://<camera-facing-pc-ip>:1935/CCTV-000001?user=CCTV-000001&pass=<publisher-password>
```

Expect the ingress port to show the camera-facing PC IP and the gate log to say `verified, forwarding video` for the Unit ID after the device connects. If there is no connection in the ingress log, check the cable, addressing, and the PC's TCP 1935 firewall rule. Scope any inbound rule to the camera IP and the camera-facing interface. Use plain RTMP on the isolated link or trusted LAN. Use the WAN overlay below for Internet traffic.

To verify the LAN overlay independently, use Docker Desktop and `models/finalboss.onnx` and run:

```powershell
python -B -m unittest discover -s platform/streaming -p 'test_*.py'
python -B enterprise/tests/check_direct_ingress.py --streams 1 --duration 10 --scene --transport rtmp --build
```

Expect only a TCP 1935 host mapping, rejections for an invalid password and path, and successful HLS and PPE JPEG delivery for the authenticated publisher.

## SRT cameras and recorder channels on a trusted LAN

Use the optional SRT overlay for a camera or recorder that supports SRT caller mode, custom Stream ID credentials and H.264 in MPEG-TS. Register a unique Unit ID for each channel and save its issued publisher credential. Set `UNIT_PUBLISH_BIND` to the camera-facing host address and `UNIT_SRT_PASSPHRASE` to a separate random 10–79 character media passphrase in the root `.env`. The passphrase is shared by SRT publishers on this listener. Keep UDP 8890 on the trusted LAN because SRT Stream ID metadata can carry the publisher credential before media encryption starts.

```powershell
docker compose --env-file enterprise/.env -f enterprise/compose.yaml up --build -d
$srt = @('--env-file', '.env', '--env-file', 'enterprise/.env', '-f', 'compose.yaml', '-f', 'compose.unit-id.yaml', '-f', 'compose.enterprise-ingress.yaml', '-f', 'compose.lan-srt-ingress.yaml', '--profile', 'inference')
docker compose @srt config --quiet
docker compose @srt up --build -d
docker compose @srt port --protocol udp unit-ingress 8890
```

In the device settings use the SiteGuard hostname or LAN address, UDP port 8890 (or the configured host port), caller mode, and the media passphrase. For Stream ID enter `publish:CCTV-000001:CCTV-000001:<publisher-password>`, substituting the registered channel's Unit ID in both positions. Keep these values out of screenshots and support logs. The [MediaMTX 1.12.3 documentation](https://github.com/bluenviron/mediamtx/tree/v1.12.3#srt-clients) shows the Stream ID format.

For repeatable verification, run from the repository root with Python, Docker Desktop, and `models/finalboss.onnx`.

```powershell
python -B -m unittest discover -s platform/streaming -p 'test_*.py'
python -B enterprise/tests/check_direct_ingress.py --streams 1 --duration 10 --scene --transport srt --build
docker compose @srt logs --tail 80 unit-ingress unit-gate mediamtx worker backend frontend
docker compose --env-file enterprise/.env -f enterprise/compose.yaml logs --tail 80 api db
```

Expect UDP port 8890 to map to the camera-facing address. The automated check expects an incorrect credential and an incorrect Unit ID to be rejected and the authorized feed to produce worker observations, HLS and an annotated PPE JPEG. Inspect `unit-ingress` for listener or media handshake issues, `unit-gate` for SRT authorization and relay messages, `api` for registry verification, `mediamtx` and `frontend` for HLS, and `worker` and `backend` for observations and snapshots. Confirm firmware support separately on every device model.

## Site to Office over encrypted ingress

Use this overlay for an Internet-reachable Office host and a camera or recorder that can **publish** H.264 outbound over RTSPS or RTMPS. Configure a public DNS hostname for the Office ingress, a certificate chain trusted by the device and valid for that hostname, and a firewall/NAT route to the selected Office TCP port. The device uses its assigned Unit ID and publisher credential. SiteGuard does not require the camera's IP in the registry. Use a separate Unit ID and credential for each recorder channel. Verify outbound publishing and the exact URL scheme on the physical device before deployment.

Set `UNIT_TLS_CERT` and `UNIT_TLS_KEY` in the root `.env` to absolute paths for the PEM certificate chain and private key. Keep both outside the repository. Start Enterprise first. From the repository root, start SiteGuard with the WAN overlay:

```powershell
$wan = @('--env-file', '.env', '--env-file', 'enterprise/.env', '-f', 'compose.yaml', '-f', 'compose.unit-id.yaml', '-f', 'compose.enterprise-ingress.yaml', '-f', 'compose.wan-ingress.yaml', '--profile', 'inference')
docker compose @wan config --quiet
docker compose @wan up --build -d
docker compose @wan ps unit-ingress
docker compose @wan logs --tail 80 unit-ingress unit-gate mediamtx worker backend frontend
```

Choose the destination format supported by the device:

```text
rtsps://CCTV-000001:PUBLISHER_PASSWORD@video.example.com:8322/CCTV-000001
rtmps://video.example.com:1936/CCTV-000001?user=CCTV-000001&pass=PUBLISHER_PASSWORD
```

The WAN overlay publishes TCP 8322 and 1936 by default. Forward only the port needed by the device. Plain RTSP 8554 stays inside the Compose network for the relay, and the dashboard and registry are separate from the camera ingress. Keep the Office dashboard private or serve it separately through HTTPS. Check `unit-ingress` for listener/certificate errors and publisher rejections, `unit-gate` for relay or registry errors, `mediamtx` and `frontend` for live media, and `worker` and `backend` for inference and snapshots. Publisher URLs contain credentials. Avoid pasting them into shared logs.

### Repeatable encrypted pilot

With Docker, Python, OpenSSL, and `models/finalboss.onnx` available, generate a disposable test certificate and run the isolated test from the repository root:

```powershell
$tls = Join-Path ([IO.Path]::GetTempPath()) ('siteguard-tls-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory $tls | Out-Null
$cert = Join-Path $tls 'server.crt'
$key = Join-Path $tls 'server.key'
openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj '/CN=unit-ingress' -addext 'subjectAltName=DNS:unit-ingress' -keyout $key -out $cert
python -B -m unittest discover -s platform/streaming -p 'test_*.py'
python -B enterprise/tests/check_direct_ingress.py --streams 1 --duration 10 --scene --transport rtmps --tls-cert $cert --tls-key $key --build
python -B enterprise/tests/check_direct_ingress.py --streams 16 --duration 30 --transport rtsps --tls-cert $cert --tls-key $key --build
```

Expect a verified TLS handshake, only the two encrypted host mappings, rejection of the wrong publisher password and path, and fresh inference observations. The test encodes each fixture once and replays it without transcoding so local encoders do not dominate the capacity measurement. The scene check also expects an authenticated HLS media segment and a complete PPE JPEG. Use the printed project names with `docker logs <platform-project>-unit-ingress-1`, `docker logs <platform-project>-unit-gate-1`, and `docker logs <platform-project>-worker-1` if a stage fails. The fixture checks the software path. Repeat with a reachable Site camera or recorder and the production certificate to verify real device compatibility.

## Physical and capacity verification

On the physical camera, record its model and firmware version and verify outbound RTSP over TCP. If using `sei` mode, verify embedded metadata on keyframes. Use a controlled scene with a visible missing helmet or vest. Check Live view, the resulting PPE incident, and the annotated JPEG for the same camera. Inspect `unit-ingress` and `unit-gate` for authentication or metadata failures, `mediamtx` for approved stream delivery, `worker` for inference, and `backend` for incident ingestion and snapshot storage.

Run the full synthetic ingress and inference check from the repository root with Docker Desktop running and `models/finalboss.onnx` present:

```powershell
python -B -m unittest discover -s platform/worker -p 'test_*.py'
python -B enterprise/tests/check_direct_ingress.py --streams 16 --duration 30 --build
python -B enterprise/tests/check_direct_ingress.py --streams 1 --scene --build
```

The check creates isolated Enterprise and SiteGuard projects, registers 16 test cameras, expects RTSP 401 for wrong passwords and paths, and publishes 16 simultaneous H.264 test streams at 640×360 and 10 FPS. Expect every Unit ID to produce fresh inference observations during the verification window. The `--scene` run publishes a cropped construction test image for the first camera and checks its HLS playlist and PPE incident JPEG. The script reports observations per camera and a Docker CPU/memory snapshot. It stops its services and retains the logs. Use the printed project names with `docker logs <project>-unit-gate-1`, `docker logs <project>-worker-1`, or `docker logs <registry-project>-api-1`. Repeat with site camera streams and the intended operating load before claiming field capacity.

The worker defaults to two ONNX inference threads. In multi-camera mode, each decoder uses one thread where the decoder exposes a thread limit, and the pipeline drops frames before converting and resizing to match the configured sampling rate. Tune `INFERENCE_THREADS` and `FRAME_INTERVAL_MS` for the production host. During the field test, record input resolution, bitrate, throughput by camera, end-to-end latency, reconnects, and peak CPU and memory over the intended operating period.

The Windows Docker pilot verified RTMPS with one authenticated H.264 publisher, a playable HLS segment, and an annotated PPE JPEG. In the 16-publisher RTSPS run, TLS and credential rejection passed and all publishers started. The worker hit model preflight timeouts during startup, then the run timed out before all camera IDs produced recent observations. The 16-camera inference acceptance check is still open. Verify the physical device and repeat the capacity check on the Office deployment host.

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

Enter a Platform password and wait for the HLS confirmation before showing the controlled PPE test scene. Expect a fresh incident for that camera and a JPEG response. Confirm moving video in **Live view** and visible boxes in **View snapshot**. Use the failing stage printed by the script to select component logs. For the physical firmware check, record the camera model and firmware version as well as whether the hardware can publish RTSP and attach Unit ID SEI without an external encoder.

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
