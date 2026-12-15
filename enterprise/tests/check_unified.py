"""Verify one-dashboard provisioning and a generated RTMP address in isolation."""

import json
import os
from pathlib import Path
from secrets import token_hex
import subprocess
import time
from http.cookiejar import CookieJar
from urllib.error import HTTPError, URLError
from urllib.request import HTTPCookieProcessor, Request, build_opener
from uuid import uuid4

ROOT = Path(__file__).resolve().parents[2]
PROJECT = "siteguard-unified-check-" + token_hex(4)
FILES = ("compose.yaml", "compose.unit-id.yaml", "compose.enterprise-ingress.yaml",
         "compose.lan-rtmp-ingress.yaml", "compose.unified-registry.yaml")
COMPOSE = ["docker", "compose", "-p", PROJECT, *[part for file in FILES for part in ("-f", file)]]
ENV = {**os.environ, "POSTGRES_PASSWORD": token_hex(24), "PLATFORM_ADMIN_PASSWORD": token_hex(24),
       "ENTERPRISE_DB_PASSWORD": token_hex(24), "ENTERPRISE_ADMIN_PASSWORD": token_hex(24),
       "ENTERPRISE_INGRESS_TOKEN": token_hex(24), "REGISTRY_MANAGEMENT_TOKEN": token_hex(24),
       "ENTERPRISE_DB_VOLUME": f"{PROJECT}_registry", "ENTERPRISE_RTMP_ORIGIN": "rtmp://unit-ingress:1935",
       "PLATFORM_RTSP_ORIGIN": "", "PLATFORM_SRT_ORIGIN": "", "UNIT_ID": "CCTV-999998", "UNIT_IDS": "CCTV-999998",
       "UNIT_PUBLISH_BIND": "127.0.0.1", "UNIT_RTMP_PORT": "0", "DASHBOARD_BIND": "127.0.0.1",
       "DASHBOARD_PORT": "0", "PLATFORM_SECURE_COOKIE": "false", "CAMERA_SOURCE": "publisher",
       "UNIFIED_EXISTING_CAMERA_ID": "CAM-01", "UNIFIED_EXISTING_CAMERA_SOURCE": "publisher"}


def compose(*args, timeout=180):
    return subprocess.run(COMPOSE + list(args), cwd=ROOT, env=ENV, check=True, timeout=timeout,
                          text=True, stdout=subprocess.PIPE).stdout.strip()


def fetch(opener, origin, path, method="GET", data=None):
    request = Request(origin + path, method=method, headers={"Content-Type": "application/json"},
                      data=json.dumps(data).encode() if data is not None else None)
    with opener.open(request, timeout=20) as response:
        body = response.read()
        return response.headers, (json.loads(body) if body and path.startswith("/api/v1/") else body)


def status(code, *args):
    try:
        fetch(*args)
    except HTTPError as error:
        assert error.code == code, f"Expected HTTP {code}, got HTTP {error.code}"
    else:
        raise AssertionError(f"Expected HTTP {code}")


def login(origin, username, password):
    opener = build_opener(HTTPCookieProcessor(CookieJar()))
    fetch(opener, origin, "/api/v1/login", "POST", {"username": username, "password": password})
    return opener


def eventually(check, label):
    for _ in range(30):
        try:
            result = check()
            if result:
                return result
        except (URLError, TimeoutError):
            pass
        time.sleep(2)
    raise AssertionError(label)


def verify_hls(opener, origin, channel, address):
    publisher_name = PROJECT + "-publisher"
    command = ["docker", "run", "--rm", "-i", "--network", f"{PROJECT}_default", "--name", publisher_name,
               "--entrypoint", "sh", "bluenviron/mediamtx:1.12.3-ffmpeg", "-c",
               'IFS= read -r address; exec ffmpeg -loglevel error -re -f lavfi -i testsrc2=size=320x240:rate=10 '
               '-t 75 -c:v libx264 -threads 1 -g 10 -preset ultrafast -tune zerolatency -f flv "$address"']
    publisher = subprocess.Popen(command, cwd=ROOT, stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        # Give discovery time to register the path before the one-shot FFmpeg publisher connects.
        for _ in range(15):
            if f"route={channel} operation=relay_start" in compose("logs", "--no-color", "unit-gate"):
                break
            time.sleep(2)
        else:
            raise AssertionError("Registry publisher path was not admitted")
        publisher.stdin.write((address + "\n").encode())
        publisher.stdin.close()
        path = f"/live/approved_{channel}/index.m3u8"
        eventually(lambda: fetch(opener, origin, path)[1].startswith(b"#EXTM3U"), "Generated RTMP URL did not reach HLS")
    finally:
        if publisher.poll() is None:
            if not publisher.stdin.closed:
                publisher.stdin.close()
            subprocess.run(["docker", "stop", "-t", "2", publisher_name], cwd=ROOT, timeout=15,
                           stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        publisher.wait(timeout=15)


def main():
    print(f"Unified test project {PROJECT}", flush=True)
    try:
        services = compose("config", "--services").splitlines()
        assert "api" in services and "db" in services and "dashboard" not in services
        compose("up", "-d", "--build", "frontend", "unit-gate", "unit-ingress", timeout=1200)
        origin = "http://" + compose("port", "frontend", "8080")
        owner = eventually(lambda: login(origin, "admin", ENV["PLATFORM_ADMIN_PASSWORD"]), "Dashboard sign-in unavailable")
        owner_dashboard = fetch(owner, origin, "/api/v1/dashboard")[1]
        assert owner_dashboard["deviceProtocols"] == ["rtmp"]
        assert next(row for row in owner_dashboard["cameras"] if row["id"] == "CAM-01")["streamUrl"] == "/live/site/index.m3u8"
        status(401, build_opener(), origin, "/api/v1/devices", "POST", {})
        user_password = token_hex(16)
        fetch(owner, origin, "/api/v1/accounts", "POST",
              {"username": "camera-user", "password": user_password, "role": "User"})
        user = login(origin, "camera-user", user_password)
        request = {"name": "Yard", "customer": "Smoke customer", "group": "Gate", "protocol": "rtmp",
                   "kind": "CCTV", "channels": 1, "request_id": uuid4().hex}
        headers, cctv = fetch(user, origin, "/api/v1/devices", "POST", request)
        assert headers.get("Cache-Control") == "no-store"
        channel, = cctv["channels"]
        assert cctv["device_unit_id"].startswith("CCTV-")
        assert channel["unit_id"] == cctv["device_unit_id"]
        assert channel["address"].startswith("rtmp://unit-ingress:1935/CH-")
        status(409, user, origin, "/api/v1/devices", "POST", request)
        _, nvr = fetch(owner, origin, "/api/v1/devices", "POST", {
            **request, "name": "Recorder", "kind": "NVR", "channels": 2, "request_id": uuid4().hex,
        })
        assert nvr["device_unit_id"].startswith("NVR-")
        assert [item["number"] for item in nvr["channels"]] == [1, 2]
        assert len({item["unit_id"] for item in nvr["channels"]}) == 2
        assert len({item["publisher_password"] for item in nvr["channels"]}) == 2
        status(404, user, origin, "/api/v1/cameras/" + nvr["channels"][0]["stream_id"] + "/publisher-credential", "POST")
        verify_hls(user, origin, channel["stream_id"], channel["address"])
        dashboard = fetch(user, origin, "/api/v1/dashboard")[1]
        assert {row["id"] for row in dashboard["cameras"]} == {channel["stream_id"]}
        assert channel["publisher_password"] not in json.dumps(dashboard)
        _, rotated = fetch(user, origin, "/api/v1/cameras/" + channel["stream_id"] + "/publisher-credential", "POST")
        assert rotated["channels"][0]["stream_id"] == channel["stream_id"]
        assert rotated["channels"][0]["publisher_password"] != channel["publisher_password"]
        print("Unified sign-in, generated CCTV/NVR IDs and credentials, retry safety, account visibility, RTMP/HLS and rotation passed.", flush=True)
    except Exception:
        for service in ("backend", "api", "unit-gate"):
            print(compose("logs", "--no-color", "--tail", "12", service), flush=True)
        raise
    finally:
        compose("down", "--volumes", "--timeout", "5")


if __name__ == "__main__":
    main()
