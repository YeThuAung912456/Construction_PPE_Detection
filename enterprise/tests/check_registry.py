"""Smoke-test the Enterprise services in a disposable Compose project."""

import json
import os
from pathlib import Path
from secrets import token_hex
import subprocess
import time
from urllib.error import HTTPError, URLError
from http.client import RemoteDisconnected
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parents[1]
COMPOSE = ["docker", "compose", "-p", "enterprise-check-" + token_hex(5), "-f", str(ROOT / "compose.yaml")]
ENV = {**os.environ, "ENTERPRISE_DB_PASSWORD": token_hex(24), "ENTERPRISE_ADMIN_PASSWORD": token_hex(24),
       "ENTERPRISE_INGRESS_TOKEN": token_hex(24), "ENTERPRISE_PORT": "0"}


def compose(*args, **options):
    return subprocess.run(COMPOSE + list(args), env=ENV, check=True, timeout=90, **options)


def request(origin, path, method="GET", data=None, token=None):
    headers = {"Content-Type": "application/json"}
    if token:
        headers["Authorization"] = "Bearer " + token
    body = json.dumps(data).encode() if data is not None else None
    with urlopen(Request(origin + path, data=body, headers=headers, method=method), timeout=4) as reply:
        body = reply.read()
        return json.loads(body) if path.startswith("/api/") and body else body


def expect_status(status, *args, **kwargs):
    try:
        request(*args, **kwargs)
    except HTTPError as error:
        assert error.code == status, error.code
    else:
        raise AssertionError(f"Expected HTTP {status}")


def wait_for_health(origin):
    for _ in range(40):
        try:
            if request(origin, "/api/v1/health") == {"status": "ok"}:
                return
        except (URLError, TimeoutError, RemoteDisconnected):
            time.sleep(1)
    raise AssertionError("API did not become healthy")


def check_publisher(unit_id, password, expected, service_token=True):
    probe = """
import json, os, sys
from urllib.error import HTTPError
from urllib.request import Request, urlopen
token = os.environ["INGRESS_TOKEN"] if sys.argv[1] == "True" else "invalid"
req = Request("http://127.0.0.1:8000/internal/publisher/verify", data=sys.stdin.buffer.read(),
              headers={"Content-Type": "application/json", "Authorization": "Bearer " + token})
try:
    with urlopen(req, timeout=4) as response:
        print(response.status)
except HTTPError as error:
    print(error.code)
"""
    reply = compose("exec", "-T", "api", "python", "-c", probe, str(service_token), text=True, capture_output=True,
                    input=json.dumps({"unit_id": unit_id, "password": password}))
    assert reply.stdout.strip() == str(expected), reply.stdout


def main():
    try:
        compose("up", "-d", "--no-build")
        address = compose("port", "dashboard", "3000", text=True, capture_output=True).stdout.strip()
        origin = "http://" + address
        wait_for_health(origin)
        assert b"SiteGuard Enterprise" in request(origin, "/")
        expect_status(401, origin, "/api/v1/devices")
        expect_status(401, origin, "/api/v1/session", "POST", {"password": "wrong-password"})
        token = request(origin, "/api/v1/session", "POST", {"password": ENV["ENTERPRISE_ADMIN_PASSWORD"]})["token"]
        assert request(origin, "/api/v1/devices", token=token) == []
        device = {"unit_id": "CCTV-000001", "name": "Lab camera"}
        created = request(origin, "/api/v1/devices", "POST", device, token)
        assert len(created["publisher_password"]) >= 32
        expect_status(409, origin, "/api/v1/devices", "POST", device, token)
        expect_status(422, origin, "/api/v1/devices", "POST", {"unit_id": "bad", "name": "Lab camera"}, token)
        expect_status(404, origin, "/internal/publisher/verify", "POST", device, token)
        check_publisher(device["unit_id"], created["publisher_password"], 204)
        check_publisher(device["unit_id"], created["publisher_password"], 403, service_token=False)
        check_publisher(device["unit_id"], "wrong-password", 403)
        check_publisher("CCTV-000002", created["publisher_password"], 403)
        compose("restart", "api")
        wait_for_health(origin)
        assert request(origin, "/api/v1/devices", token=token) == [{**device, "enabled": True}]
        request(origin, "/api/v1/session", "DELETE", token=token)
        expect_status(401, origin, "/api/v1/devices", token=token)
        print("Enterprise registry, authentication, persistence and publisher binding passed.", flush=True)
    except Exception:
        compose("logs", "--tail", "35", "api", "dashboard")
        raise
    finally:
        compose("down", "--volumes", "--timeout", "5")


if __name__ == "__main__":
    main()
