"""Verify simultaneous synthetic Unit IDs through isolated MediaMTX paths."""

import argparse
import json
import subprocess
import time
from uuid import UUID, uuid4

from unit_id import IdentityError, validate_unit_id

SCHEMA = UUID("5db432d0-4cd9-48c6-ae98-0000014c312b")
IMAGE = "bluenviron/mediamtx:1.12.3"
PUBLISH = """
set -eu
ffmpeg -loglevel error -f lavfi -i color=size=64x64:rate=2 -frames:v 1 \
  -c:v libx264 -tune zerolatency -g 1 -bsf:v "$1" /tmp/fixture.mp4
exec ffmpeg -loglevel error -re -stream_loop -1 -i /tmp/fixture.mp4 -t 240 \
  -c:v copy -f rtsp -rtsp_transport tcp "$2"
"""


def docker(*args):
    return subprocess.check_output(["docker", *args], timeout=30)


def ffmpeg(*args):
    return ("--entrypoint", "ffmpeg", IMAGE + "-ffmpeg", "-loglevel", "error", *args)


def read_access_unit(network, url, reader):
    return docker("run", "--rm", "--network", network, "--name", reader, *ffmpeg(
        "-rtsp_transport", "tcp", "-i", url, "-an", "-c:v", "copy",
        "-frames:v", "1", "-f", "h264", "-",
    ))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--streams", type=int, choices=range(2, 17), default=2, metavar="2–16")
    args = parser.parse_args()
    network = "siteguard-sei-" + uuid4().hex[:12]
    server = network + "-relay"
    docker("network", "create", "--internal", network)
    containers = []
    try:
        docker("run", "--rm", "-d", "--network", network, "--name", server, IMAGE)
        containers.append(server)
        time.sleep(2)
        devices = tuple(f"CCTV-{index:06}" for index in range(1, args.streams + 1))
        urls = {unit: f"rtsp://{server}:8554/{unit}" for unit in devices}
        for unit, url in urls.items():
            publisher = network + "-" + unit.lower()
            payload = json.dumps({"v": 1, "unit_id": unit}, separators=(",", ":")).replace(":", r"\:")
            docker("run", "--rm", "-d", "--network", network, "--name", publisher,
                   "--entrypoint", "sh", IMAGE + "-ffmpeg", "-c", PUBLISH, "fixture",
                   f"h264_metadata=sei_user_data='{SCHEMA}+{payload}'", url)
            containers.append(publisher)
        time.sleep(3)
        for unit, url in urls.items():
            reader = network + "-reader-" + unit.lower()
            containers.append(reader)
            access_unit = read_access_unit(network, url, reader)
            validate_unit_id(access_unit, schema_uuid=SCHEMA, registered_unit_id=unit)
            wrong = next(candidate for candidate in devices if candidate != unit)
            try:
                validate_unit_id(access_unit, schema_uuid=SCHEMA, registered_unit_id=wrong)
            except IdentityError as exc:
                if str(exc) != "unit ID does not match registry":
                    raise
            else:
                raise AssertionError("accepted a mismatched registry ID")
            print(f"{unit}: SEI preserved through MediaMTX and wrong binding rejected")
    finally:
        if containers:
            subprocess.run(
                ["docker", "stop", "-t", "2", *reversed(containers)],
                timeout=30, check=False, capture_output=True,
            )
        docker("network", "rm", network)


if __name__ == "__main__":
    main()
