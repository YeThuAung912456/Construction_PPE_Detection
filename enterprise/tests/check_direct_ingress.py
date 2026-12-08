"""Exercise registry-only RTSP publishing and concurrent SiteGuard inference."""

import argparse
from http.cookiejar import CookieJar
import json
import os
from pathlib import Path
from secrets import token_hex
import subprocess
import time
from urllib.error import HTTPError
from urllib.request import HTTPCookieProcessor, Request, build_opener

from check_registry import request, wait_for_health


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
    parser.add_argument("--scene", action="store_true", help="verify HLS and a PPE snapshot from the first feed")
    args = parser.parse_args()
    if args.duration < 10:
        parser.error("--duration must be at least 10 seconds")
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
               UNIT_IDENTITY_MODE="registry", MODEL_FORMAT="yolo11", MODEL_PATH="/models/finalboss.onnx")
    publishers = []

    def compose(command, *args, timeout=120):
        return run(command + list(args), f"{command[3]} {' '.join(args[:2])}", env, timeout)

    def db(sql):
        return compose(platform, "exec", "-T", "postgres", "psql", "-U", "siteguard", "-d", "siteguard", "-Atc", sql)

    def publish(name, unit, password, duration, detached=False, path=None):
        command = ["docker", "run", "--rm"]
        if detached:
            command.append("-d")
        command += ["--name", name, "--network", f"{platform_project}_default"]
        if args.scene and detached and unit == unit_ids[0]:
            fixture = ROOT / "frontend/dashboard/public/feed/north-gate.jpg"
            command += ["--mount", f"type=bind,source={fixture},target=/scene.jpg,readonly"]
            input_args = ["-loop", "1", "-framerate", "10", "-i", "/scene.jpg",
                          "-vf", "crop=490:194:150:470,scale=980:388,format=yuv420p"]
        else:
            input_args = ["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=10"]
        command += ["--entrypoint", "ffmpeg", IMAGE, "-loglevel", "error", "-re", *input_args,
                    "-t", str(duration), "-c:v", "libx264", "-threads", "1", "-preset", "ultrafast",
                    "-tune", "zerolatency", "-g", "10", "-f", "rtsp", "-rtsp_transport", "tcp",
                    f"rtsp://{unit}:{password}@unit-ingress:8554/{path or unit}"]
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
        deadline = time.monotonic() + 45
        while time.monotonic() < deadline:
            data = json.loads(fetch("/api/v1/dashboard"))
            camera = next(row for row in data["cameras"] if row["id"] == first)
            incident = next((row for row in data["incidents"] if row["cameraId"] == first), None)
            try:
                playlist = fetch(camera["streamUrl"])
            except HTTPError as error:
                if error.code != 404:
                    raise
                playlist = b""
            if playlist.startswith(b"#EXTM3U") and incident:
                jpeg = fetch(incident["imageUrl"])
                if jpeg.startswith(b"\xff\xd8") and jpeg.endswith(b"\xff\xd9"):
                    print(f"{first}: HLS playlist and PPE incident JPEG {incident['id']} verified.", flush=True)
                    return
            time.sleep(3)
        raise RuntimeError(f"frontend/worker/backend {first}: HLS and incident JPEG were not ready before timeout")

    try:
        print(f"Registry project {registry_project}; Platform project {platform_project}", flush=True)
        if args.build:
            print("Building Enterprise registry images.", flush=True)
            compose(registry, "build", "api", "dashboard", timeout=1200)
            print("Building SiteGuard backend, frontend, ingress gate, and worker images.", flush=True)
            compose(platform, "build", "backend", "frontend", "unit-gate", "worker", timeout=1200)
        compose(registry, "up", "-d", "--no-build")
        address = compose(registry, "port", "dashboard", "3000")
        origin = "http://" + address.splitlines()[0]
        wait_for_health(origin)
        token = request(origin, "/api/v1/session", "POST", {"password": env["ENTERPRISE_ADMIN_PASSWORD"]})["token"]
        passwords = {unit: request(origin, "/api/v1/devices", "POST", {"unit_id": unit, "name": unit}, token)
                     ["publisher_password"] for unit in unit_ids}
        compose(platform, "up", "-d", "--no-build", "postgres", "backend", "frontend", "mediamtx", "unit-ingress",
                "unit-gate", "worker")
        time.sleep(5)
        first = unit_ids[0]
        for label, password, path in (("wrong-password", "invalid-password", first),
                                      ("wrong-path", passwords[first], unit_ids[-1] if args.streams > 1 else "CCTV-999999")):
            probe = subprocess.run(publish(f"{platform_project}-{label}", first, password, 2, path=path),
                                   cwd=ROOT, timeout=35, capture_output=True, encoding="utf-8", errors="replace")
            if probe.returncode == 0 or "401 Unauthorized" not in probe.stderr:
                raise RuntimeError(f"unit-ingress {label}: expected RTSP 401")
        print("RTSP rejected wrong password and wrong path.", flush=True)
        for unit, password in passwords.items():
            name = f"{platform_project}-{unit.lower()}"
            run(publish(name, unit, password, args.duration + 180, detached=True), f"RTSP publisher {unit}")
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
    finally:
        cleanup = [(platform + ["stop"], "Platform cleanup"), (registry + ["stop"], "registry cleanup")]
        if publishers:
            cleanup.insert(0, (["docker", "stop", "-t", "2", *publishers], "publisher cleanup"))
        for command, stage in cleanup:
            try:
                run(command, stage, env, timeout=45)
            except RuntimeError as error:
                print(error, flush=True)
        print("See the isolated project names above for retained component logs.", flush=True)


if __name__ == "__main__":
    main()
