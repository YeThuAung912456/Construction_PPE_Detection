"""Verify RTSP publisher credentials against the Enterprise registry."""

import json
from urllib.error import HTTPError, URLError
from urllib.request import Request, urlopen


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
