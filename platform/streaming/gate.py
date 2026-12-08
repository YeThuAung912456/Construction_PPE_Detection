"""Authorize one RTSP publisher and relay its verified H.264 access units."""

from hmac import compare_digest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from secrets import token_hex
import signal
from threading import Event, Thread
from time import monotonic
from uuid import UUID

import gi

gi.require_version("Gst", "1.0")
from gi.repository import Gst

from publisher_auth import registry_verifier
from unit_id import IdentityError, IdentityMissing, MAX_ACCESS_UNIT, UNIT_ID, validate_unit_id

SCHEMA_UUID = UUID("5db432d0-4cd9-48c6-ae98-0000014c312b")
READER = "unit-gate"
GATE_TTL = 15
INPUT_FORMAT = "video/x-h264,stream-format=byte-stream,alignment=au"


def auth_handler(device, verify_publisher, reader_password):
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if self.path != "/auth" or not 0 < length <= 4096:
                    raise ValueError
                request = json.loads(self.rfile.read(length))
                if not isinstance(request, dict):
                    raise ValueError
                key = request.get("password")
                allowed = (
                    request.get("protocol") == "rtsp"
                    and request.get("path") == device
                    and isinstance(key, str)
                    and (
                        (request.get("action") == "publish" and request.get("user") == device
                         and verify_publisher(device, key))
                        or (request.get("action") == "read" and request.get("user") == READER
                            and compare_digest(key.encode(), reader_password.encode()))
                    )
                )
            except (ValueError, TypeError):
                allowed = False
            self.send_response(204 if allowed else 403)
            self.end_headers()

        def log_message(self, _format, *_args):
            pass

    return Handler


def check_pipeline(pipeline, name):
    message = pipeline.get_bus().pop_filtered(Gst.MessageType.ERROR | Gst.MessageType.EOS)
    if message:
        raise RuntimeError(name + " disconnected")


def relay(device, reader_password, stop):
    source = Gst.parse_launch(
        "rtspsrc name=src protocols=tcp latency=200 ! rtph264depay ! "
        f"h264parse config-interval=-1 ! {INPUT_FORMAT} ! "
        "appsink name=frames sync=false max-buffers=4"
    )
    rtsp = source.get_by_name("src")
    rtsp.set_property("location", f"rtsp://unit-ingress:8554/{device}")
    rtsp.set_property("user-id", READER)
    rtsp.set_property("user-pw", reader_password)
    frames = source.get_by_name("frames")
    output = None
    started = monotonic()
    last_identity = None
    start_time = None
    try:
        source.set_state(Gst.State.PLAYING)
        last_frame = monotonic()
        while not stop.is_set():
            sample = frames.emit("try-pull-sample", Gst.SECOND)
            check_pipeline(source, "ingress")
            if output is not None:
                check_pipeline(output, "approved stream")
            now = monotonic()
            if now - (last_identity if last_identity is not None else started) >= GATE_TTL:
                raise RuntimeError("unit ID validation expired")
            if sample is None:
                if now - last_frame >= 5:
                    raise RuntimeError("ingress timed out")
                continue
            last_frame = now
            buffer = sample.get_buffer()
            size = buffer.get_size()
            if not 0 < size <= MAX_ACCESS_UNIT:
                raise IdentityError("invalid access-unit size")
            try:
                validate_unit_id(buffer.extract_dup(0, size), schema_uuid=SCHEMA_UUID, registered_unit_id=device)
                last_identity = now
            except IdentityMissing:
                pass
            if output is None:
                if last_identity is None or buffer.has_flags(Gst.BufferFlags.DELTA_UNIT):
                    continue
                output = Gst.parse_launch(
                    "appsrc name=video is-live=true format=time ! h264parse config-interval=-1 ! "
                    "rtspclientsink name=publish protocols=tcp"
                )
                video = output.get_by_name("video")
                video.set_property("caps", sample.get_caps())
                output.get_by_name("publish").set_property("location", f"rtsp://mediamtx:8554/approved_{device}")
                output.set_state(Gst.State.PLAYING)
                print(f"{device}: verified, forwarding video")
            if video.get_property("current-level-buffers") >= 90:
                raise RuntimeError("approved stream cannot keep up")
            copy = buffer.copy_deep()
            timestamps = [value for value in (buffer.pts, buffer.dts) if value != Gst.CLOCK_TIME_NONE]
            if start_time is None and timestamps:
                start_time = min(timestamps)
            if start_time is not None:
                for field in ("pts", "dts"):
                    value = getattr(copy, field)
                    if value != Gst.CLOCK_TIME_NONE:
                        setattr(copy, field, max(0, value - start_time))
            if video.emit("push-buffer", copy) != Gst.FlowReturn.OK:
                raise RuntimeError("approved stream stopped")
    finally:
        source.set_state(Gst.State.NULL)
        if output is not None:
            output.set_state(Gst.State.NULL)


def main():
    device = os.environ["UNIT_ID"]
    if not UNIT_ID.fullmatch(device):
        raise SystemExit("unit-gate configuration: set a CCTV-000000 Unit ID.")
    registry_url = os.getenv("UNIT_REGISTRY_VERIFY_URL")
    if registry_url:
        token = os.environ["ENTERPRISE_INGRESS_TOKEN"]
        verify_publisher = registry_verifier(registry_url, token)
    else:
        password = os.environ["UNIT_PUBLISH_PASSWORD"]
        if len(password) < 16:
            raise SystemExit("unit-gate configuration: set a publisher password of at least 16 characters.")

        def verify_publisher(_device, key):
            return compare_digest(key.encode(), password.encode())
    reader_password = token_hex(24)
    stop = Event()
    for sig in (signal.SIGTERM, signal.SIGINT):
        signal.signal(sig, lambda *_: stop.set())
    Gst.init(None)
    auth = ThreadingHTTPServer(("", 8081), auth_handler(device, verify_publisher, reader_password))
    Thread(target=auth.serve_forever, daemon=True).start()
    try:
        while not stop.is_set():
            try:
                relay(device, reader_password, stop)
            except (IdentityError, RuntimeError) as error:
                print(f"{device}: {error}")
                stop.wait(2)
    finally:
        auth.shutdown()
        auth.server_close()


if __name__ == "__main__":
    main()
