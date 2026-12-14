"""Authorize camera ingest and private relay reads."""

from hmac import compare_digest
import json
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen

READER = "unit-gate"


def authorize(request, devices, verify_publisher, reader_password, allow_rtmp=False, allow_srt=False):
    if not isinstance(request, dict):
        return False
    device = request.get("path")
    password = request.get("password")
    if not isinstance(device, str) or device not in devices or not isinstance(password, str):
        return False
    protocol, action, user = (request.get(key) for key in ("protocol", "action", "user"))
    if action == "publish":
        return (protocol == "rtsp" or (allow_rtmp and protocol == "rtmp") or
                (allow_srt and protocol == "srt")) and (
            user == device and verify_publisher(device, password)
        )
    return action == "read" and protocol == "rtsp" and user == READER and compare_digest(
        password.encode(), reader_password.encode()
    )


def registry_verifier(url, token):
    def verify(device, password):
        request = Request(
            url,
            data=json.dumps({"unit_id": device, "password": password}).encode(),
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
