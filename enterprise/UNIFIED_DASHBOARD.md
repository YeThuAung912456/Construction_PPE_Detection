# CCTV and NVR setup in Smart Monitoring

Smart Monitoring's **Cameras → Add CCTV or NVR** uses the normal dashboard account. The Registry API and its PostgreSQL service run inside the same Compose project. The unified profile publishes the Smart Monitoring dashboard and the selected media ingress. The Registry browser service on port 8180 is absent from this profile.

## Create a device and configure it

1. Sign in to Smart Monitoring and open **Cameras → Add CCTV or NVR**.
2. Select CCTV or NVR, enter its name, customer and optional group, and select the native outbound publish protocol. For an NVR, enter the number of channels that will publish individually.
3. Select **Create CCTV** or **Create NVR**. A CCTV receives one generated Unit ID. An NVR receives a parent Unit ID and separate channel Unit IDs. Every channel receives a generated stream path and Publisher Password.
4. For RTMP or RTMPS, copy the generated **Custom Address** into the camera's native RTMP Custom Address. On an NVR, select the corresponding channel in the setup dialog before copying. Use H.264. For RTSP Publish and SRT Caller, use the corresponding fields in the setup dialog and the matching central ingress overlay.
5. Save the credentials in the site's approved credential store before closing the dialog. The database stores password hashes. To issue another password, open the channel in Cameras and select **Edit → Generate new setup**. Update the camera before reconnecting with the new password.

The Registry creates the device, channels and credentials in one transaction and enables the channels for live ingest. SiteGuard imports the generated IDs under the creating account's camera permissions. The Inventory keeps provisioned channels visible while they wait for a gateway slot. Publisher username and path are the immutable stream ID, and the device/channel Unit IDs are the identifiers operators see in the platform.

## Start the unified stack

Prerequisites are Docker Compose, an existing SiteGuard `.env`, and `enterprise/.env` with database credentials and `ENTERPRISE_INGRESS_TOKEN`. Set a distinct random `REGISTRY_MANAGEMENT_TOKEN` of at least 32 characters in the same environment file. Set `ENTERPRISE_RTMP_ORIGIN` to the camera-reachable server address including its port, and set `UNIT_PUBLISH_BIND` in the root configuration to an address currently assigned to the SiteGuard PC.

From the repository root, for an isolated LAN with RTMP, run:

```powershell
$unified = @('--env-file','.env','--env-file','enterprise/.env','-f','compose.yaml','-f','compose.unit-id.yaml','-f','compose.enterprise-ingress.yaml','-f','compose.lan-rtmp-ingress.yaml','-f','compose.unified-registry.yaml','--profile','inference')
docker compose @unified config --quiet
docker compose @unified up --build -d frontend worker unit-ingress unit-gate
```

Open Smart Monitoring on its existing dashboard port, normally 8080. For WAN, choose the [TLS overlay](README.md#site-to-office-over-encrypted-ingress) in place of the LAN RTMP overlay and use an RTMPS origin. To offer native RTSP Publish, configure `PLATFORM_RTSP_ORIGIN` and expose the matching listener. To offer SRT Caller, configure `PLATFORM_SRT_ORIGIN` and the SRT overlay's `UNIT_SRT_PASSPHRASE`. The create form offers protocols with configured publish addresses. Configure only addresses that match listeners actually enabled on the deployment.

### Migrate existing records and feeds

The existing Smart Monitoring database stays in its original Compose volume when the project name stays the same. For an existing separate Enterprise Registry, back up its database and set `ENTERPRISE_DB_VOLUME` to its existing volume name, commonly `siteguard-enterprise_database`. Stop the old Enterprise dashboard, API and database before starting the unified stack against that volume, so PostgreSQL has one writer. The Registry migration adds nullable provisioning references and preserves existing Unit IDs, password hashes and stream paths. Use a fresh project-scoped Registry volume if there is no previous Registry.

If the old stack has an explicit `CAMERA_SOURCE` for `CAM-01` or another pre-existing standalone camera, set `UNIFIED_EXISTING_CAMERA_ID` to that existing inventory ID and set `UNIFIED_EXISTING_CAMERA_SOURCE` to the previous source. This retains the existing `site` stream and its AI worker while new devices use their authenticated outbound routes. Check the camera-facing address and the intended RTMP origin before switching the live stack. To roll back, stop the unified Registry database first and restart the prior services using their original volume and configuration.

## Repeatable verification

```powershell
python -B enterprise/tests/check_unified.py
python -B -m unittest discover -s platform/worker -p 'test_supervise.py'
node enterprise/frontend/check-publisher.mjs
```

The isolated Docker check uses one dashboard with no separate Registry UI. It creates a CCTV and a two-channel NVR, verifies unique credentials and duplicate-request behavior, checks camera permissions, publishes H.264 with the generated CCTV URL, reads its HLS playlist, and rotates the per-channel credential. The backend container build runs Go tests including the RTMP, RTSP and SRT address-format checks. The dashboard container build runs TypeScript and Vite.

For a browser check, sign in once, create a CCTV and an NVR, and confirm the setup dialog shows generated IDs, a copyable address and separate NVR channel details. Close and reopen **Edit → Generate new setup** to verify password reissue for an existing channel.

| Component | Failure inspection |
| --- | --- |
| Dashboard create form and sign-in | `docker compose @unified logs --tail 60 frontend backend`. Check the status of `POST /api/v1/devices` in the browser; redact setup response bodies. |
| Registry provisioning or migration | `docker compose @unified logs --tail 60 api db`. Look for `platform_provision`, `registry_request` or migration errors. Check that management and ingress tokens are distinct and that the old database writer has stopped. |
| Generated setup or video | `docker compose @unified logs --tail 60 unit-ingress unit-gate mediamtx worker`. Check the advertised host and port, credential acceptance and H.264. Keep publisher addresses out of shared logs. |
