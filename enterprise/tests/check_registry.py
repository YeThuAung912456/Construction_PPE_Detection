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
       "ENTERPRISE_INGRESS_TOKEN": token_hex(24), "ENTERPRISE_PORT": "0",
       "ENTERPRISE_RTMP_ORIGIN": "rtmp://192.0.2.10:1935"}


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


def check_publisher(unit_id, password, expected, service_token=True, protocol=None):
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
    data = {"unit_id": unit_id, "password": password}
    if protocol:
        data["protocol"] = protocol
    reply = compose("exec", "-T", "api", "python", "-c", probe, str(service_token), text=True, capture_output=True,
                    input=json.dumps(data))
    assert reply.stdout.strip() == str(expected), reply.stdout


def provision_recorder(origin, token, customer_name):
    def create(path, data):
        return request(origin, "/api/v2/" + path, "POST", data, token)

    customer = create("customers", {"name": customer_name})
    scope = "customers/" + customer["id"]
    site = create(scope + "/sites", {"name": "Main Gate"})
    device = create(scope + "/devices", {"site_id": site["id"], "unit_id": "NVR-001", "name": "Recorder",
                                        "kind": "NVR", "manufacturer": "Test", "model": "Recorder", "firmware": "1"})
    return scope, device


def check_channel_registry(origin, token):
    scope, device = provision_recorder(origin, token, "First Test Customer")
    second_scope, second_device = provision_recorder(origin, token, "Second Test Customer")
    path = f"{scope}/devices/{device['id']}/channels"
    second_path = f"{second_scope}/devices/{second_device['id']}/channels"
    data = {"unit_id": "100000001", "name": "Gate", "number": 1, "protocol": "rtmp"}
    expect_status(401, origin, "/api/v2/customers")
    channel = request(origin, "/api/v2/" + path, "POST", data, token)
    other = request(origin, "/api/v2/" + second_path, "POST", data, token)
    assert channel["stream_id"] != other["stream_id"]
    expect_status(409, origin, "/api/v2/" + path, "POST", {**data, "number": 2}, token)
    sibling = request(origin, "/api/v2/" + path, "POST", {**data, "unit_id": None, "number": 2}, token)
    assert sibling["unit_id"].startswith("CAM-") and sibling["device_id"] == channel["device_id"]
    expect_status(404, origin, f"/api/v2/{second_scope}/devices/{device['id']}/channels", "POST", data, token)
    change_path = f"/api/v2/{scope}/channels/{channel['id']}"
    wrong_scope = f"/api/v2/{second_scope}/channels/{channel['id']}/credential"
    expect_status(404, origin, wrong_scope, "POST", token=token)
    expect_status(404, origin, f"/api/v2/{second_scope}/channels/{channel['id']}/ingest", "PUT", {"enabled": True}, token)
    selected = request(origin, change_path + "/ingest", "PUT", {"enabled": True}, token)
    assert selected["ingest_enabled"]
    changed = request(origin, change_path, "PATCH", {"unit_id": "YGN-WAREHOUSE-01"}, token)
    assert changed["stream_id"] == channel["stream_id"] and changed["unit_id"] == "YGN-WAREHOUSE-01"
    check_publisher(channel["stream_id"], channel["publisher_password"], 204, protocol="rtmp")
    check_publisher(channel["stream_id"], channel["publisher_password"], 403, protocol="rtsp")
    check_publisher(other["stream_id"], channel["publisher_password"], 403, protocol="rtmp")
    rotated = request(origin, change_path + "/credential", "POST", token=token)
    check_publisher(channel["stream_id"], channel["publisher_password"], 403, protocol="rtmp")
    check_publisher(channel["stream_id"], rotated["publisher_password"], 204, protocol="rtmp")
    request(origin, change_path + "/credential", "DELETE", token=token)
    check_publisher(channel["stream_id"], rotated["publisher_password"], 403, protocol="rtmp")
    expect_status(409, origin, change_path + "/ingest", "PUT", {"enabled": True}, token)
    check_publisher(sibling["stream_id"], sibling["publisher_password"], 204, protocol="rtmp")
    inventory = request(origin, f"/api/v2/{scope}/inventory", token=token)
    assert len(inventory["channels"]) == 2
    assert next(row for row in inventory["channels"] if row["id"] == channel["id"])["ingest_enabled"] is False
    assert all("publisher_password" not in row for row in inventory["channels"])
    print("Customer scope, numeric and generated Unit IDs, NVR channels, rename, rotation, and revocation passed.", flush=True)


def main():
    try:
        compose("up", "-d", "--no-build")
        address = compose("port", "dashboard", "3000", text=True, capture_output=True).stdout.strip()
        origin = "http://" + address
        wait_for_health(origin)
        assert b"SiteGuard Enterprise" in request(origin, "/")
        expect_status(401, origin, "/api/v1/devices")
        expect_status(401, origin, "/api/v1/session", "POST", {"password": "wrong-password"})
        session = request(origin, "/api/v1/session", "POST", {"password": ENV["ENTERPRISE_ADMIN_PASSWORD"]})
        assert session["rtmp_origin"] == ENV["ENTERPRISE_RTMP_ORIGIN"]
        token = session["token"]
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
        rotate_path = f"/api/v1/devices/{device['unit_id']}/publisher-password"
        expect_status(401, origin, rotate_path, "POST")
        expect_status(404, origin, "/api/v1/devices/CCTV-000002/publisher-password", "POST", token=token)
        rotated = request(origin, rotate_path, "POST", token=token)
        assert rotated["unit_id"] == device["unit_id"]
        assert len(rotated["publisher_password"]) >= 32
        assert rotated["publisher_password"] != created["publisher_password"]
        check_publisher(device["unit_id"], created["publisher_password"], 403)
        check_publisher(device["unit_id"], rotated["publisher_password"], 204)
        check_channel_registry(origin, token)
        compose("restart", "api")
        wait_for_health(origin)
        assert request(origin, "/api/v1/devices", token=token) == [{**device, "enabled": True}]
        check_publisher(device["unit_id"], rotated["publisher_password"], 204)
        request(origin, "/api/v1/session", "DELETE", token=token)
        expect_status(401, origin, "/api/v1/devices", token=token)
        print("Enterprise registry, authentication, rotation, persistence and publisher binding passed.", flush=True)
    except Exception:
        compose("logs", "--tail", "35", "api", "dashboard")
        raise
    finally:
        compose("down", "--volumes", "--timeout", "5")


if __name__ == "__main__":
    main()
