"""Verify SiteGuard HLS and a fresh PPE incident for one camera."""

import argparse
from datetime import datetime, timezone
from getpass import getpass
from http.cookiejar import CookieJar
import json
import time
from urllib.error import URLError
from urllib.parse import urljoin
from urllib.request import HTTPCookieProcessor, Request, build_opener


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("camera_id")
    parser.add_argument("--url", default="http://127.0.0.1:8080/")
    parser.add_argument("--username", default="admin")
    parser.add_argument("--timeout", type=int, default=120)
    args = parser.parse_args()
    opener = build_opener(HTTPCookieProcessor(CookieJar()))

    def fetch(path, body=None, method=None):
        request = Request(urljoin(args.url, path), data=body, method=method)
        if body is not None:
            request.add_header("Content-Type", "application/json")
        with opener.open(request, timeout=10) as response:
            return response.read()

    stage = "backend login"
    signed_in = False
    try:
        fetch("/api/v1/login", json.dumps({
            "username": args.username, "password": getpass("Platform password: "),
        }).encode())
        signed_in = True
        stage = "backend dashboard"
        data = json.loads(fetch("/api/v1/dashboard"))
        camera = next((row for row in data["cameras"] if row["id"] == args.camera_id), None)
        if not camera or not camera.get("streamUrl"):
            raise ValueError("camera is missing or has no configured stream")
        stage = "frontend / MediaMTX HLS"
        playlist = fetch(camera["streamUrl"]).decode()
        if not playlist.startswith("#EXTM3U"):
            raise ValueError("response is not an HLS playlist")
        print(f"HLS playlist available for {args.camera_id}.", flush=True)

        stage = "worker / backend incident ingestion"
        observed_at = datetime.fromisoformat(data["observedAt"]).astimezone(timezone.utc)
        deadline = time.monotonic() + args.timeout
        print("Show the controlled PPE test scene now.", flush=True)
        while time.monotonic() < deadline:
            data = json.loads(fetch("/api/v1/dashboard"))
            incident = next((row for row in data["incidents"] if row["cameraId"] == args.camera_id
                             and datetime.fromisoformat(row["occurredAt"]) >= observed_at), None)
            if incident:
                stage = "backend snapshot delivery"
                jpeg = fetch(incident["imageUrl"])
                if not jpeg.startswith(b"\xff\xd8") or not jpeg.endswith(b"\xff\xd9"):
                    raise ValueError("snapshot response is not a complete JPEG")
                print(f"Fresh incident {incident['id']} and JPEG received.")
                print("Open Live Monitoring and View snapshot to confirm moving video and visible annotation boxes.")
                return
            time.sleep(3)
        raise ValueError("no fresh incident before timeout")
    except (OSError, ValueError, URLError) as error:
        detail = f"HTTP {error.code}" if hasattr(error, "code") else (
            str(error) if isinstance(error, ValueError) else type(error).__name__
        )
        raise SystemExit(f"{stage}: {detail}") from None
    finally:
        if signed_in:
            try:
                fetch("/api/v1/session", method="DELETE")
            except OSError:
                print("backend logout: could not revoke the test session")


if __name__ == "__main__":
    main()
