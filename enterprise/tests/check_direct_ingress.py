"""Exercise registry-only RTSP publishing and concurrent SiteGuard inference."""

import argparse
import base64
from http.cookiejar import CookieJar
import json
import os
from pathlib import Path
from secrets import token_hex
import socket
import ssl
import subprocess
import time
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode, urljoin
from urllib.request import HTTPCookieProcessor, Request, build_opener

from check_registry import provision_recorder, request, wait_for_health


ROOT = Path(__file__).resolve().parents[2]
IMAGE = "bluenviron/mediamtx:1.12.3-ffmpeg"


def run(command, stage, env=None, timeout=120):
    try:
        result = subprocess.run(
            command, cwd=ROOT, env=env, capture_output=True, encoding="utf-8",
            errors="replace", timeout=timeout,
        )
    except subprocess.TimeoutExpired:
        raise RuntimeError(f"{stage}: timed out after {timeout}s") from None
    if result.returncode:
        raise RuntimeError(f"{stage}: exit {result.returncode}; inspect the component logs")
    return result.stdout.strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--streams", type=int, choices=range(1, 17), default=2, metavar="1-16")
    parser.add_argument("--duration", type=int, default=30, help="seconds of simultaneous inference to verify")
    parser.add_argument("--build", action="store_true", help="build images before starting the test")
    parser.add_argument("--reuse-registry-dashboard", action="store_true",
                        help="reuse the existing siteguard-enterprise-dashboard image when building")
    parser.add_argument("--scene", action="store_true", help="verify HLS and a PPE snapshot from the first feed")
    parser.add_argument("--overlay", action="store_true", help="verify detection preview and person boxes")
    parser.add_argument("--transport", choices=("rtsp", "rtmp", "rtsps", "rtmps", "srt"), default="rtsp")
    parser.add_argument("--registry-channels", action="store_true", help="use NVR channels with immutable stream IDs")
    parser.add_argument("--auto-discovery", action="store_true", help="enable Registry channels after the test stack starts")
    parser.add_argument("--tls-cert", type=Path)
    parser.add_argument("--tls-key", type=Path)
    args = parser.parse_args()
    if args.duration < 10:
        parser.error("--duration must be at least 10 seconds")
    if args.overlay and not args.scene:
        parser.error("--overlay requires --scene")
    if args.auto_discovery and (not args.registry_channels or args.streams > 15):
        parser.error("--auto-discovery requires --registry-channels and up to 15 streams in this test")
    tls_enabled = args.transport in ("rtsps", "rtmps")
    uses_rtmp = args.transport in ("rtmp", "rtmps")
    uses_srt = args.transport == "srt"
    if tls_enabled and not all(path and path.is_file() for path in (args.tls_cert, args.tls_key)):
        parser.error("encrypted tests require --tls-cert and --tls-key; use a test certificate for DNS:unit-ingress")
    unit_ids = [f"CCTV-{index:06}" for index in range(1, args.streams + 1)]
    suffix = token_hex(4)
    registry_project = f"registry-direct-{suffix}"
    platform_project = f"platform-direct-{suffix}"
    registry = ["docker", "compose", "-p", registry_project, "-f", "enterprise/compose.yaml"]
    platform = ["docker", "compose", "-p", platform_project, "-f", "compose.yaml",
                "-f", "compose.unit-id.yaml", "-f", "compose.enterprise-ingress.yaml", "--profile", "inference"]
    env = dict(os.environ, ENTERPRISE_DB_PASSWORD=token_hex(24), ENTERPRISE_ADMIN_PASSWORD=token_hex(24),
               ENTERPRISE_INGRESS_TOKEN=token_hex(24), ENTERPRISE_PORT="0",
               ENTERPRISE_NETWORK=f"{registry_project}_default", POSTGRES_PASSWORD=token_hex(24),
               PLATFORM_ADMIN_PASSWORD=token_hex(24), PLATFORM_SECURE_COOKIE="false",
               DASHBOARD_BIND="127.0.0.1", DASHBOARD_PORT="0", UNIT_PUBLISH_BIND="127.0.0.1",
               UNIT_PUBLISH_PORT="0", UNIT_ID=unit_ids[0], UNIT_IDS=",".join(unit_ids),
               UNIT_IDENTITY_MODE="registry", MODEL_FORMAT="yolo11", MODEL_PATH="/models/finalboss.onnx",
               REGISTRY_AUTO_DISCOVERY="true" if args.auto_discovery else "false")
    port = {"rtsp": 8554, "rtmp": 1935, "rtsps": 8322, "rtmps": 1936, "srt": 8890}[args.transport]
    if tls_enabled:
        platform[-2:-2] = ["-f", "compose.wan-ingress.yaml"]
        env.update(UNIT_TLS_CERT=str(args.tls_cert.resolve()), UNIT_TLS_KEY=str(args.tls_key.resolve()),
                   UNIT_RTSPS_PORT="0", UNIT_RTMPS_PORT="0")
    elif uses_rtmp:
        platform[-2:-2] = ["-f", "compose.lan-rtmp-ingress.yaml"]
        env["UNIT_RTMP_PORT"] = "0"
    elif uses_srt:
        platform[-2:-2] = ["-f", "compose.lan-srt-ingress.yaml"]
        env.update(UNIT_SRT_PORT="0", UNIT_SRT_PASSPHRASE=token_hex(24))
    publishers = []
    fixture_volume = f"{platform_project}-fixtures"
    fixture_ready = False

    def compose(command, *args, timeout=120):
        return run(command + list(args), f"{command[3]} {' '.join(args[:2])}", env, timeout)

    def db(sql):
        return compose(platform, "exec", "-T", "postgres", "psql", "-U", "siteguard", "-d", "siteguard", "-Atc", sql)

    def encode_fixtures():
        mount = ["--mount", f"type=volume,source={fixture_volume},target=/fixtures"]
        ffmpeg = ["--entrypoint", "ffmpeg", IMAGE, "-loglevel", "error", "-filter_threads", "1"]
        encoder = ["-frames:v", "20", "-c:v", "libx264", "-threads", "1", "-tune", "zerolatency",
                   "-g", "10", "-pix_fmt", "yuv420p"]
        run(["docker", "run", "--rm", *mount, *ffmpeg, "-f", "lavfi", "-i", "testsrc2=size=640x360:rate=10",
             *encoder, "/fixtures/test.mp4"], "fixture encode")
        if args.scene:
            fixture = ROOT / "frontend/dashboard/public/feed/north-gate.jpg"
            run(["docker", "run", "--rm", *mount, "--mount", f"type=bind,source={fixture},target=/scene.jpg,readonly",
                 *ffmpeg, "-loop", "1", "-framerate", "10", "-i", "/scene.jpg", "-vf",
                 "crop=490:194:150:470,scale=980:388", *encoder, "/fixtures/scene.mp4"], "PPE scene encode")

    def publish(name, unit, password, duration, detached=False, path=None):
        command = ["docker", "run", "--rm"]
        if detached:
            command.append("-d")
        fixture = "scene.mp4" if args.scene and detached and unit == unit_ids[0] else "test.mp4"
        command += ["--name", name, "--network", f"{platform_project}_default",
                    "--mount", f"type=volume,source={fixture_volume},target=/fixtures,readonly",
                    "--entrypoint", "ffmpeg", IMAGE, "-loglevel", "error", "-re", "-stream_loop", "-1",
                    "-i", f"/fixtures/{fixture}", "-t", str(duration), "-c:v", "copy"]
        if uses_rtmp:
            query = urlencode({"user": unit, "pass": password})
            command += ["-f", "flv", f"{args.transport}://unit-ingress:{port}/{path or unit}?{query}"]
        elif uses_srt:
            stream_id = f"publish:{path or unit}:{unit}:{password}"
            command += ["-f", "mpegts", f"srt://unit-ingress:{port}?streamid={stream_id}"
                        f"&passphrase={env['UNIT_SRT_PASSPHRASE']}&pkt_size=1316"]
        else:
            command += ["-f", "rtsp", "-rtsp_transport", "tcp",
                        f"{args.transport}://{unit}:{password}@unit-ingress:{port}/{path or unit}"]
        return command

    def check_scene(first):
        address = compose(platform, "port", "frontend", "8080").splitlines()[0]
        origin = "http://" + address
        opener = build_opener(HTTPCookieProcessor(CookieJar()))

        def fetch(path, payload=None):
            req = Request(origin + path, data=payload, headers={"Content-Type": "application/json"})
            with opener.open(req, timeout=10) as response:
                return response.read()

        fetch("/api/v1/login", json.dumps({
            "username": "admin", "password": env["PLATFORM_ADMIN_PASSWORD"],
        }).encode())
        deadline = time.monotonic() + 90
        hls_seen, incident_seen = False, False
        overlay_seen = not args.overlay
        while time.monotonic() < deadline:
            try:
                data = json.loads(fetch("/api/v1/dashboard"))
            except (TimeoutError, URLError) as error:
                if isinstance(error, HTTPError) and error.code not in (502, 503, 504):
                    raise
                print(f"frontend/backend dashboard request: {type(error).__name__}; retrying", flush=True)
                time.sleep(3)
                continue
            camera = next(row for row in data["cameras"] if row["id"] == first)
            incident = next((row for row in data["incidents"] if row["cameraId"] == first), None)
            try:
                playlist = fetch(camera["streamUrl"])
            except HTTPError as error:
                if error.code != 404:
                    raise
                playlist = b""
            if playlist.startswith(b"#EXTM3U") and not hls_seen:
                hls_seen = True
                print(f"{first}: HLS playlist available.", flush=True)
            if incident and not incident_seen:
                incident_seen = True
                print(f"{first}: backend recorded PPE incident {incident['id']}.", flush=True)
            if not overlay_seen:
                raw = fetch(f"/api/v1/cameras/{first}/detections")
                if raw:
                    preview = json.loads(raw)
                    image = base64.b64decode(preview["jpeg"], validate=True)
                    if not image.startswith(b"\xff\xd8") or not image.endswith(b"\xff\xd9"):
                        raise RuntimeError(f"worker/backend {first}: invalid detection preview JPEG")
                    for box in preview["people"]:
                        if not (0 <= box["x"] < box["x"] + box["width"] <= preview["width"]
                                and 0 <= box["y"] < box["y"] + box["height"] <= preview["height"]):
                            raise RuntimeError(f"worker/backend {first}: detection box outside its frame")
                    if preview["people"]:
                        overlay_seen = True
                        print(f"{first}: detection preview JPEG and person boxes verified.", flush=True)
            if playlist.startswith(b"#EXTM3U") and incident and overlay_seen:
                media_url = camera["streamUrl"]
                for _ in range(2):
                    entries = [line for line in playlist.decode().splitlines() if line and not line.startswith("#")]
                    if not entries:
                        break
                    media_url = urljoin(media_url, entries[-1])
                    playlist = fetch(media_url)
                    if playlist and not playlist.startswith(b"#EXTM3U"):
                        break
                if not playlist or playlist.startswith(b"#EXTM3U"):
                    raise RuntimeError(f"frontend {first}: HLS playlist had no playable media segment")
                jpeg = fetch(incident["imageUrl"])
                if jpeg.startswith(b"\xff\xd8") and jpeg.endswith(b"\xff\xd9"):
                    print(f"{first}: HLS media segment and PPE incident JPEG {incident['id']} verified.", flush=True)
                    return
            time.sleep(3)
        raise RuntimeError(f"frontend/worker/backend {first}: HLS={hls_seen}, incident={incident_seen}, "
                           f"overlay={overlay_seen} before timeout")

    try:
        print(f"Registry project {registry_project}; Platform project {platform_project}", flush=True)
        if args.build:
            print("Building Enterprise registry images.", flush=True)
            registry_services = ["api"] if args.reuse_registry_dashboard else ["api", "dashboard"]
            compose(registry, "build", *registry_services, timeout=1200)
            print("Building SiteGuard backend, frontend, ingress gate, and worker images.", flush=True)
            compose(platform, "build", "backend", "frontend", "unit-gate", "worker", timeout=1200)
        run(["docker", "volume", "create", fixture_volume], "fixture volume creation")
        fixture_ready = True
        encode_fixtures()
        compose(registry, "up", "-d", "--no-build")
        address = compose(registry, "port", "dashboard", "3000")
        origin = "http://" + address.splitlines()[0]
        wait_for_health(origin)
        token = request(origin, "/api/v1/session", "POST", {"password": env["ENTERPRISE_ADMIN_PASSWORD"]})["token"]
        if args.registry_channels:
            scope, device = provision_recorder(origin, token, "Direct Ingress Test")
            channel_api = f"/api/v2/{scope}/devices/{device['id']}/channels"
            channels = [request(origin, channel_api, "POST", {
                "unit_id": str(100000000 + index), "name": f"Camera {index}", "number": index,
                "protocol": "rtmp" if uses_rtmp else "srt" if uses_srt else "rtsp",
            }, token) for index in range(1, args.streams + 1)]
            passwords = {channel["stream_id"]: channel["publisher_password"] for channel in channels}
            unit_ids[:] = list(passwords)
            if args.auto_discovery:
                env.update(UNIT_ID="CCTV-999998", UNIT_IDS="CCTV-999998")
            else:
                env.update(UNIT_ID=unit_ids[0], UNIT_IDS=",".join(unit_ids))
        else:
            passwords = {unit: request(origin, "/api/v1/devices", "POST", {"unit_id": unit, "name": unit}, token)
                         ["publisher_password"] for unit in unit_ids}
        compose(platform, "up", "-d", "--no-build", "postgres", "backend", "frontend", "mediamtx", "unit-ingress",
                "unit-gate", "worker")
        time.sleep(5)
        if args.auto_discovery:
            for channel in channels:
                assert db(f"SELECT count(*) FROM cameras WHERE id='{channel['stream_id']}'") == "0"
                request(origin, f"/api/v2/{scope}/channels/{channel['id']}/ingest", "PUT", {"enabled": True}, token)
            for _ in range(15):
                discovered = set(db("SELECT id FROM cameras WHERE registry_managed AND media_path IS NOT NULL").splitlines())
                if set(unit_ids).issubset(discovered):
                    break
                time.sleep(2)
            else:
                raise RuntimeError("backend registry discovery did not reconcile newly enabled channels")
            print("New Registry channels admitted with the original running stack and static Unit ID configuration.", flush=True)
            time.sleep(3)
        if tls_enabled or uses_rtmp:
            mappings = json.loads(compose(platform, "ps", "--format", "json", "unit-ingress").splitlines()[0])
            if isinstance(mappings, list):
                mappings = mappings[0]
            expected_ports = {8322, 1936} if tls_enabled else {1935}
            if {entry["TargetPort"] for entry in mappings["Publishers"]} != expected_ports:
                raise RuntimeError(f"unit-ingress: expected only host port mappings {sorted(expected_ports)}")
        if uses_srt:
            compose(platform, "port", "--protocol", "udp", "unit-ingress", str(port))
        if tls_enabled:
            address = compose(platform, "port", "unit-ingress", str(port)).splitlines()[0]
            host, mapped_port = address.rsplit(":", 1)
            context = ssl.create_default_context(cafile=str(args.tls_cert))
            with socket.create_connection((host, int(mapped_port)), timeout=8) as connection:
                with context.wrap_socket(connection, server_hostname="unit-ingress") as tls:
                    print(f"{args.transport.upper()} certificate verified using {tls.version()}.", flush=True)
        first = unit_ids[0]
        def auth_failures():
            if uses_srt:
                return compose(platform, "logs", "--no-color", "unit-gate").count("SRT authorization denied")
            return compose(platform, "logs", "--no-color", "unit-ingress").count("authentication failed")

        for label, password, path in (("wrong-password", "invalid-password", first),
                                      ("wrong-path", passwords[first], unit_ids[-1] if args.streams > 1 else "CCTV-999999")):
            before = auth_failures() if uses_rtmp or uses_srt else 0
            try:
                probe = subprocess.run(
                    publish(f"{platform_project}-{label}", first, password, 2, path=path),
                    cwd=ROOT, timeout=35, capture_output=True, encoding="utf-8", errors="replace",
                )
            except subprocess.TimeoutExpired:
                raise RuntimeError(f"unit-ingress {label}: publisher probe timed out") from None
            if uses_rtmp or uses_srt:
                # The short FFmpeg sender can finish before MediaMTX closes an unauthorized connection.
                for _ in range(8):
                    if auth_failures() > before:
                        break
                    time.sleep(1)
                rejected = auth_failures() > before
            else:
                rejected = probe.returncode != 0 and "401 Unauthorized" in probe.stderr
            if not rejected:
                raise RuntimeError(f"unit-ingress {label}: expected {args.transport.upper()} authentication rejection")
        print(f"{args.transport.upper()} rejected wrong password and wrong path.", flush=True)
        for unit, password in passwords.items():
            name = f"{platform_project}-{unit.lower()}"
            run(publish(name, unit, password, args.duration + 300, detached=True), f"publisher {unit}")
            publishers.append(name)

        def active_units():
            return set(db("SELECT DISTINCT camera_id FROM frame_samples "
                          "WHERE observed_at > now() - interval '18 seconds'").splitlines())

        deadline = time.monotonic() + 120
        while not set(unit_ids).issubset(active_units()):
            if time.monotonic() >= deadline:
                missing = ", ".join(sorted(set(unit_ids) - active_units()))
                raise RuntimeError(f"worker observation startup timed out; missing {missing}")
            time.sleep(3)
        if args.registry_channels:
            expected_unit = channels[0]["unit_id"]
            for _ in range(12):
                if db(f"SELECT registry_unit_id FROM cameras WHERE id='{first}'") == expected_unit:
                    break
                time.sleep(3)
            else:
                raise RuntimeError("backend registry_metadata: initial Unit ID was not imported")
            channel_path = f"/api/v2/{scope}/channels/{channels[0]['id']}"
            renamed = request(origin, channel_path, "PATCH", {"unit_id": "YGN-WAREHOUSE-01"}, token)
            assert renamed["stream_id"] == first
            for _ in range(12):
                if db(f"SELECT registry_unit_id FROM cameras WHERE id='{first}'") == renamed["unit_id"]:
                    break
                time.sleep(3)
            else:
                raise RuntimeError("backend registry_metadata: renamed Unit ID did not synchronize")
            assert first in active_units()
            print("Registry Unit ID imported and renamed without changing the inference camera key.", flush=True)
        start = db("SELECT now()")
        deadline = time.monotonic() + args.duration
        while time.monotonic() < deadline:
            missing = set(unit_ids) - active_units()
            if missing:
                raise RuntimeError(f"worker observations stalled for {', '.join(sorted(missing))}")
            time.sleep(3)
        print(db(f"SELECT camera_id, count(*) FROM frame_samples WHERE observed_at >= '{start}' "
                 "GROUP BY camera_id ORDER BY camera_id"))
        print(f"PASS: {args.streams} registry-authenticated H.264 streams produced fresh observations "
              f"throughout a {args.duration}s interval.")
        containers = compose(platform, "ps", "-q").splitlines()
        print(run(["docker", "stats", "--no-stream", "--format", "{{.Name}} {{.CPUPerc}} {{.MemUsage}}",
                   *containers], "Docker resource sample"))
        if args.scene:
            check_scene(first)
        if args.auto_discovery:
            request(origin, f"/api/v2/{scope}/channels/{channels[0]['id']}/ingest", "PUT", {"enabled": False}, token)
            for _ in range(15):
                if db(f"SELECT (media_path IS NULL)::int FROM cameras WHERE id='{first}'") == "1":
                    break
                time.sleep(2)
            else:
                raise RuntimeError("backend registry discovery did not disable the selected channel")
            for _ in range(10):
                gate_log = compose(platform, "logs", "--no-color", "unit-gate")
                if f"route={first} operation=relay_stop" in gate_log:
                    break
                time.sleep(2)
            else:
                raise RuntimeError("unit-gate did not stop forwarding the disabled channel")
            time.sleep(6)
            start = db("SELECT now()")
            for _ in range(15):
                history = db(f"SELECT count(*) FROM frame_samples WHERE camera_id='{first}'")
                siblings = set(db(f"SELECT DISTINCT camera_id FROM frame_samples WHERE observed_at >= '{start}'").splitlines())
                if int(history) > 0 and set(unit_ids[1:]).issubset(siblings) and first not in siblings:
                    break
                time.sleep(2)
            else:
                raise RuntimeError("disabled channel history or continued sibling inference could not be verified")
            print("Disabling one Registry channel preserved its history and sibling observations.", flush=True)
    finally:
        cleanup = [(platform + ["stop"], "Platform cleanup"), (registry + ["stop"], "registry cleanup")]
        if publishers:
            cleanup.insert(0, (["docker", "stop", "-t", "2", *publishers], "publisher cleanup"))
        if fixture_ready:
            cleanup.append((["docker", "volume", "rm", fixture_volume], "fixture volume cleanup"))
        for command, stage in cleanup:
            try:
                run(command, stage, env, timeout=45)
            except RuntimeError as error:
                print(error, flush=True)
        print("See the isolated project names above for retained component logs.", flush=True)


if __name__ == "__main__":
    main()
