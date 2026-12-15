"""Authorize camera ingest and private relay reads."""

from hmac import compare_digest
import json
import re
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

READER = "unit-gate"
REGISTRY_STREAM = re.compile(r"CH-[0-9a-f]{32}")


def discover_streams(url, token, static):
    request = Request(url, headers={"Authorization": f"Bearer {token}"})
    with urlopen(request, timeout=3) as response:
        rows = json.loads(response.read(32769))
    if not isinstance(rows, list) or len(rows) > 16:
        raise ValueError("invalid registry channel count")
    dynamic = []
    seen = set(static)
    for row in rows:
        stream = row.get("stream_id") if isinstance(row, dict) else None
        if not isinstance(stream, str) or REGISTRY_STREAM.fullmatch(stream) is None:
            raise ValueError("invalid registry stream ID")
        if stream not in seen:
            seen.add(stream)
            dynamic.append(stream)
    return set(static) | set(dynamic[:16 - len(static)])


def authorize(request, devices, verify_publisher, reader_password, allow_rtmp=False, allow_srt=False):
    if not isinstance(request, dict):
        return False
    device = request.get("path")
    password = request.get("password")
    if not isinstance(device, str) or device not in devices or not isinstance(password, str):
        return False
    protocol, action, user = (request.get(key) for key in ("protocol", "action", "user"))
    if action == "publish":
        if device.startswith("CH-"):
            return (protocol == "rtsp" or (allow_rtmp and protocol == "rtmp") or
                    (allow_srt and protocol == "srt")) and user == device and verify_publisher(device, password, protocol)
        return (protocol == "rtsp" or (allow_rtmp and protocol == "rtmp") or
                (allow_srt and protocol == "srt")) and (
            user == device and verify_publisher(device, password)
        )
    return action == "read" and protocol == "rtsp" and user == READER and compare_digest(
        password.encode(), reader_password.encode()
    )


def registry_verifier(url, token):
    def verify(device, password, protocol=None):
        data = {"unit_id": device, "password": password}
        if protocol is not None:
            data["protocol"] = protocol
        request = Request(
            url,
            data=json.dumps(data).encode(),
            headers={"Authorization": f"Bearer {token}", "Content-Type": "application/json"},
            method="POST",
        )
        try:
            with urlopen(request, timeout=3) as response:
                return response.status == 204
        except HTTPError as error:
            print(f"unit-gate registry verify {device}: HTTP {error.code}")
            error.close()
        except (URLError, OSError) as error:
            print(f"unit-gate registry verify {device}: {type(error).__name__}")
        return False

    return verify
