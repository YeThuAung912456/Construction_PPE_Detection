# Device-initiated Unit ID integration

This release adds scoped device and channel provisioning to the existing Registry and connects the new identifiers to the existing SiteGuard media and AI path. Use [unified dashboard setup](UNIFIED_DASHBOARD.md) to create CCTV and NVR devices in Smart Monitoring. Read [Enterprise setup](README.md) for existing network overlays and [camera AI configuration](../platform/CAMERA_AI.md) for the existing worker.

## Architecture and identity

```mermaid
flowchart LR
  Owner[Enterprise administrator] --> Registry[Registry API and PostgreSQL]
  Registry --> Setup[Channel address and one-time password]
  Setup -. device settings .-> Device[CCTV or NVR channel]
  Device -->|Outbound publish| Ingress[MediaMTX ingress]
  Ingress -->|Publish authorization| Gate[Unit gate]
  Gate -->|Channel UUID and credential check| Registry
  Gate -->|Approved H.264| Media[Private MediaMTX]
  Media -->|HLS| Dashboard[SiteGuard dashboard]
  Media -->|Shared channel stream| AI[SiteGuard AI worker]
  AI -->|Events keyed by channel UUID| Backend[SiteGuard backend and PostgreSQL]
  Backend -->|Read scoped channel metadata| Registry
  Backend --> Dashboard
```

The Registry stores customer, site, device, channel and credential UUIDs. The operator enters or generates a channel Unit ID such as `100000001`. That string is case sensitive, keeps leading zeros and may contain 1–64 ASCII letters, digits, underscores and hyphens. Device Unit IDs and channel Unit IDs are separately unique per customer. Multiple customers can use the same channel Unit ID.

The publisher path and username are the immutable `CH-` plus the channel UUID's 32 lowercase hexadecimal characters. The gate passes that identity, the transport protocol and the separate opaque password to the Registry. The Registry resolves the channel, its customer and its parent device using foreign keys. It checks the password hash and protocol before MediaMTX accepts the publisher. Renaming a channel Unit ID keeps its path, camera key and history. Reconnect authentication uses the channel identity and credential. The transport listener is selected server-side and the customer enters only the destination and credentials in the camera or recorder.

The additive [Registry schema](backend/registry.sql) runs transactionally under the startup migration lock. The legacy `device` table and `CCTV-000001` URLs remain usable. The dashboard schema adds a nullable `registry_unit_id` column. New channels start as Owner-visible cameras under the existing role rules. The Registry administrator is platform-wide. Customer-scoped keys and foreign keys do not provide customer login isolation. Customer self-service requires account-to-customer authorization in both applications before rollout.

## Provision and test a compatible device

1. Start the Enterprise Registry with the Compose command in its [setup guide](README.md). Keep its existing named database volume. Set `ENTERPRISE_RTMP_ORIGIN` in `enterprise/.env` to the camera-reachable SiteGuard RTMP address or the WAN RTMPS hostname with its configured port.
2. Sign in and open **CCTV and NVR provisioning**. Add the customer, its site, and the physical CCTV or NVR. For a CCTV create channel 1. For an NVR create each outgoing channel separately. A channel Unit ID can be entered or generated. Use the channel's generated credentials in the matching NVR channel configuration.
3. In the platform's root `.env`, set `REGISTRY_AUTO_DISCOVERY=true` and keep any existing static `UNIT_IDS`. Set `UNIT_PUBLISH_BIND` to the server's camera-facing interface. After starting the Enterprise ingress stack once, turn on **Enable live ingest** for each new channel in the Registry. The gate and monitoring API reconcile enabled channels periodically, and the worker starts each discovered channel independently. Wait for the camera to appear in the monitoring dashboard before saving the destination on a device without automatic reconnect. The current gateway reserves its static routes first and accepts the oldest enabled Registry channels in the remaining slots, up to 16 total. With the default legacy route present, there are up to 15 dynamic slots. Move an unused dynamic route out of the queue by disabling it. Where automatic discovery is disabled, the existing static `UNIT_IDS` workflow also accepts `CH-…` stream IDs.
4. Start the applicable overlay. For an isolated LAN with RTMP, use the following command. For WAN use the existing [TLS ingress procedure](README.md#site-to-office-over-encrypted-ingress) and verify the device trusts the server certificate. The customer site initiates the connection. Configure reachability on the central platform side.

```powershell
$lan = @('--env-file','.env','--env-file','enterprise/.env','-f','compose.yaml','-f','compose.unit-id.yaml','-f','compose.enterprise-ingress.yaml','-f','compose.lan-rtmp-ingress.yaml','--profile','inference')
docker compose @lan config --quiet
docker compose @lan up --build -d
docker compose @lan port unit-ingress 1935
```

5. For cameras with a combined RTMP custom-address field, paste **CCTV Custom Address**. The address uses the registered stream path and `user`/`pass` query credentials. For RTSP Publish and SRT use the base format in the Enterprise setup guide, substituting the `CH-…` stream ID for both the path and username. Verify endpoint type and supported authentication fields on the exact firmware before entering credentials. The current RTMP authorization expects the published path and username to match and receives the secret as a separate password.
6. Expect the gate to report `verified, forwarding video`. Sign in to the monitoring dashboard as Owner, find the displayed Unit ID in Cameras and open Live View. The first Registry import fills the camera name, customer and site where local values are still defaults. A Unit ID rename is picked up on the next metadata refresh. Check a new event in Review when the assigned model has evidence to report.
7. To change the publisher password, select **Generate new credentials**. **Revoke** disables future authentication and removes the channel from automatic discovery. **Disable live ingest** withdraws the dynamic route from the gate, playback and inference while retaining its inventory and history. Existing authenticated transport sessions can remain connected. Stop an affected active stream at the central ingress in addition to revoking its credential when immediate containment is required. Static routes are controlled by the deployment configuration.

### Platform Access modes

Use the selected subpage or protocol in the device's **Platform Access** menu to identify which central receiver it requires.

| Device menu | Required central receiver | SiteGuard status |
| --- | --- | --- |
| RTMP custom address, native RTSP publish destination, SRT caller | Matching MediaMTX listener and Registry credential | Existing direct-publish path. Choose the corresponding LAN or TLS overlay. |
| Hikvision ISUP/EHome | Hikvision ISUP CMS accepts the device's registration ID and authentication key, then the server requests live media through the device-initiated session | Vendor adapter requires a compatible device, official SDK package, applicable licensing and a physical live-media test. [Hikvision ISUP setup](https://enpinfo.hikvision.com/hkwsen/unzip/20230410194813_20373_doc/GUID-486047D9-64D6-4E5E-B816-442AEFEFD8FD.html) |
| Dahua Auto Registration | Dahua-compatible registration service receives the Sub-Device ID, verifies the session and obtains media through the supported SDK flow | Vendor adapter requires official SDK access and a device exposing Auto Registration. [Dahua Auto Registration manual](https://material.dahuasecurity.com/uploads/cpq/DOR/PUM0007870/Dahua_All-in-one_AI_Traffic_Camera_User_s_Manual_V1.0.0.pdf#page=43) |
| GB/T 28181 / SIP | SIP registrar authenticates the device and negotiates channel media. An RTP/PS receiver associates the negotiated media session with that accepted registration | Requires a central SIP and media adapter, the exact device profile and physical WAN testing. [GB28181 media receiver reference](https://docs.zlmediakit.com/guide/protocol/gb28181/push_streaming.html) |
| Hik-Connect, ONVIF or standard SDK Service | Vendor cloud integration, an ONVIF client or a vendor device client respectively | A device with only these options has no confirmed native outbound receiver for this deployment. |

## Compatibility evidence

| Hardware or transport | Evidence and result |
| --- | --- |
| Hikvision DS-2CD1047G2H-LIU, V5.8.10 build 241205 | Physical LAN RTSP read delivered the H.264 substream to SiteGuard MediaMTX/HLS. The camera network capabilities returned `isSupportEhome=false` and the EHome capabilities endpoint returned HTTP 403. The manufacturer lists RTSP, ONVIF, ISAPI, SDK and Hik-Connect. No native RTMP, RTMPS, SRT, RTSP Publish or GB/T 28181 path was confirmed on this unit. The custom Hik-Connect server field and Device Number 88 are not proof of an arbitrary self-hosted publish protocol. Classified as unsupported for this release's direct onboarding, pending new firmware or vendor evidence. [Hikvision model datasheet](https://assets.hikvision.com/prd/public/all/doc/m000108247/DS-2CD1047G2H-LIUF_Datasheet_20241128.pdf) |
| Hikvision ISUP / EHome | Official ISUP SDK provides separate registration and live-media operations. A compatible physical device, SDK package, redistribution permission and a tested central adapter are prerequisites. The standard SDK Service setting alone establishes none of those. [ISUP SDK reference](https://open.hikvision.com/docs/docId?productId=5cda567cf47ae80dd41a54b3&version=%2F20cb4ea9062b4e7eba3f3dff540b0e23) |
| Dahua camera with RTMP Custom Address | A candidate for physical outbound testing. Record exact model and firmware, H.264 settings, accepted path/credential syntax, publish/reconnect results and WAN reachability during UAT. |
| NVR, any brand | Manual channel provisioning works for recorders capable of making independent native outbound publish connections per channel. Manufacturer-specific discovery, synchronization and automatic replacement detection need an adapter and physical qualification. |
| Other manufacturers and protocols | Uniview, Axis, Hanwha, Vivotek, Tiandy, Reolink, Milesight, Bosch and OEM direct publishing are unverified until model and firmware are supplied and tested. WHIP, GB/T 28181, Dahua Auto Registration and vendor SDK sessions are outside the implemented adapter path. |

MediaMTX already serves the platform's publishers and HLS consumers, and its HTTP authorization payload supplies distinct path, protocol and credential fields. The current gate uses GStreamer to validate and relay H.264 without requiring firmware modifications. FFmpeg is used in verification. SRS and ZLMediaKit are future evaluation candidates when a validated device requires additional central protocols. [MediaMTX authentication](https://mediamtx.org/docs/features/authentication)

## Repeatable verification

Prerequisites are Docker Desktop or Docker Engine with Compose, Python 3.12, Node.js, the model at `models/finalboss.onnx`, and enough CPU and RAM for the stand-alone database, streaming and inference containers.

```powershell
docker compose --env-file enterprise/.env -f enterprise/compose.yaml build
node enterprise/frontend/check-publisher.mjs
python -B -m unittest discover -s platform/streaming -p 'test_*.py'
python -B -m unittest discover -s platform/worker -p 'test_supervise.py'
python -B enterprise/tests/check_registry.py
python -B enterprise/tests/check_direct_ingress.py --streams 1 --duration 10 --transport rtmp --registry-channels --scene --build --reuse-registry-dashboard
python -B enterprise/tests/check_direct_ingress.py --streams 2 --duration 10 --transport rtsp --registry-channels --build --reuse-registry-dashboard
python -B enterprise/tests/check_direct_ingress.py --streams 2 --duration 10 --transport rtmp --registry-channels --auto-discovery --build
python -B enterprise/tests/check_direct_ingress.py --streams 1 --duration 10 --transport srt --registry-channels --auto-discovery --build
```

The Registry tests check duplicate Unit IDs, identical IDs in different customers, cross-customer references, manual NVR channels, generated IDs, channel renames, protocol binding, rotation, revocation and old credentials. The ingress test uses a software publisher and checks that the renamed Unit ID keeps the same inference key. With `--scene` it also checks live HLS and a PPE JPEG. A software-publisher pass qualifies the central software path. Physical compatibility, Site-to-Office reachability and camera reconnect behavior require independent evidence.

The worker includes an independent evidence and ByteTrack check. After the LAN images are built, run `docker compose @lan run --rm --no-deps worker --check-evidence`. Expect five people annotated in one JPEG, no duplicate unchanged violations, and successful ByteTrack association and track recovery.

| Component | Failure checks |
| --- | --- |
| Registry setup or migration | `docker compose --env-file enterprise/.env -f enterprise/compose.yaml logs --tail 80 api db dashboard`. Check the HTTP status without sharing credential responses. |
| Publisher and authorization | `docker compose @lan logs --tail 80 unit-ingress unit-gate`. Check interface binding, camera reachability, exact path and matching username, configured transport, credentials and H.264. |
| Dashboard metadata or HLS | `docker compose @lan logs --tail 80 backend frontend mediamtx`. Check `backend registry_metadata`, Owner access, and the approved media path. |
| AI events | `docker compose @lan logs --tail 80 worker backend`. Check the model mount, frame flow, inference configuration and incident API. |

### Stability and capacity procedures

Run the direct-ingress test on an isolated server with `--streams 16 --duration 3600` for a one-hour load test. Use durations `86400` and `259200` for 24/72-hour soak tests. Capture Docker CPU and memory, database growth, video bitrate, frame age and inference throughput throughout the run. In a separate physical UAT window, disconnect one source, change its DHCP lease, and restart the central media service. Record the time until the same channel UUID produces video and events again. Confirm adjacent channels continue through each operation. Validate failover only after deploying redundant ingress, registry and workers.

Estimate continuous ingress from concurrent publishers multiplied by measured bitrate. An illustrative 100 streams at 2 Mb/s use 200 Mb/s before protocol overhead, and continuous recording of the same streams would consume roughly 2.16 TB/day before storage overhead. Measure encoder settings, viewer egress, worker inference FPS and storage separately. This is sizing arithmetic. This release has no validated production camera-count or availability guarantee.

### Release boundaries and rollback

This phase implements opt-in dynamic admission for Registry channels, backward-compatible static assignment, one H.264 stream per channel, one existing AI profile per monitoring camera, and scoped credential management. Customer-account isolation, signed tokens, independent main/substream records, physical replacement history, active vendor adapters, session telemetry, immediate session revocation, recording, distributed scheduling and production uptime testing remain open.

Before UAT back up both PostgreSQL databases and preserve current image references. To roll back, restore the previous Compose/image versions with the same database volumes and remove newly added `CH-` IDs from the legacy stack's input configuration. Keep the additive tables and column until rollback validation completes. Avoid removing named volumes during the pilot.

### Verification record

On 15 December 2026 the Registry API test, browser provisioning test, 14 gate tests, publisher URL check and worker evidence check passed on the development PC. The isolated RTMP trial `platform-direct-6a47bfc6` produced HLS media and a PPE JPEG from one simulated channel and preserved the inference key through a Unit ID rename. The isolated RTSP trial `platform-direct-752627cc` accepted two simulated channels on the same NVR and observed both over the 10-second check. These runs provide software integration evidence. Native physical push, WAN, 16-channel capacity and 24/72-hour soak testing are pending.

The discovery update passed the Registry API checks for scoped enable, disable and revocation, and the browser enable/disable check. The gate suite now covers ordered admission around static routes and invalid discovery data. The worker suite covers independently managed discovered channels and the legacy opt-in boundary. The RTMP trial `platform-direct-0458335c` admitted two simulated channels after startup. Both produced inference observations. Disabling one stopped its relay, preserved its history and left the other producing observations. Each discovered channel has its own inference process so changing one channel leaves others running. Those workers share the host's CPU and memory budget, so route slots are not an inference capacity guarantee.

The SRT trial `platform-direct-a1bd596a` admitted one simulated H.264 channel after startup, rejected an incorrect password and path, and continued inference under the same camera key after its Unit ID changed. Disabling the channel stopped its relay and preserved its observation history.
