"""Authorize camera publishers and relay approved H.264 streams."""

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

from publisher_auth import READER, REGISTRY_STREAM, authorize, discover_streams, registry_verifier
from unit_id import IdentityError, IdentityMissing, MAX_ACCESS_UNIT, UNIT_ID, validate_unit_id

SCHEMA_UUID = UUID("5db432d0-4cd9-48c6-ae98-0000014c312b")
GATE_TTL = 15
INPUT_FORMAT = "video/x-h264,stream-format=byte-stream,alignment=au"


def auth_handler(active_devices, verify_publisher, reader_password, allow_rtmp, allow_srt):
    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            try:
                length = int(self.headers.get("Content-Length", "0"))
                if self.path != "/auth" or not 0 < length <= 4096:
                    raise ValueError
                request = json.loads(self.rfile.read(length))
                allowed = authorize(
                    request, active_devices(), verify_publisher,
                    reader_password, allow_rtmp=allow_rtmp, allow_srt=allow_srt,
                )
                if not allowed and isinstance(request, dict) and request.get("protocol") == "srt":
                    print("unit-gate SRT authorization denied: check publisher mode, Unit ID and registry credential.", flush=True)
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


def relay(device, reader_password, stop, require_sei):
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
            if require_sei and now - (last_identity if last_identity is not None else started) >= GATE_TTL:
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
            if require_sei:
                try:
                    validate_unit_id(buffer.extract_dup(0, size), schema_uuid=SCHEMA_UUID, registered_unit_id=device)
                    last_identity = now
                except IdentityMissing:
                    pass
            if output is None:
                if (require_sei and last_identity is None) or buffer.has_flags(Gst.BufferFlags.DELTA_UNIT):
                    continue
                output = Gst.parse_launch(
                    "appsrc name=video is-live=true format=time ! h264parse config-interval=-1 ! "
                    "rtspclientsink name=publish protocols=tcp"
                )
                video = output.get_by_name("video")
                video.set_property("caps", sample.get_caps())
                output.get_by_name("publish").set_property("location", f"rtsp://mediamtx:8554/approved_{device}")
                output.set_state(Gst.State.PLAYING)
                mode = "registry credentials and SEI" if require_sei else "registry credentials"
                print(f"unit-gate {device}: verified, forwarding video ({mode})")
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


def run_relay(device, reader_password, stop, require_sei):
    while not stop.is_set():
        try:
            relay(device, reader_password, stop, require_sei)
        except (IdentityError, RuntimeError) as error:
            print(f"unit-gate {device}: {error}")
            stop.wait(2)


def main():
    devices = (os.getenv("UNIT_IDS") or os.environ["UNIT_ID"]).split(",")
    channel_paths = [device for device in devices if REGISTRY_STREAM.fullmatch(device)]
    if len(devices) > 16 or len(set(devices)) != len(devices) or not all(
        UNIT_ID.fullmatch(device) or device in channel_paths for device in devices
    ):
        raise SystemExit("unit-gate configuration: set up to 16 distinct legacy Unit IDs or Registry stream IDs.")
    registry_url = os.getenv("UNIT_REGISTRY_VERIFY_URL")
    discovery_url = os.getenv("UNIT_REGISTRY_DISCOVERY_URL") if os.getenv("REGISTRY_AUTO_DISCOVERY") == "true" else None
    allow_rtmp = os.getenv("UNIT_ALLOW_RTMP") == "true"
    allow_srt = os.getenv("UNIT_ALLOW_SRT") == "true"
    if allow_rtmp and not registry_url:
        raise SystemExit("unit-gate configuration: RTMPS requires the Enterprise registry.")
    if allow_srt and not registry_url:
        raise SystemExit("unit-gate configuration: SRT requires the Enterprise registry.")
    identity_mode = os.getenv("UNIT_IDENTITY_MODE", "sei")
    if (channel_paths or discovery_url) and (identity_mode != "registry" or not registry_url):
        raise SystemExit("unit-gate configuration: CH stream IDs require Enterprise registry mode.")
    if identity_mode not in ("sei", "registry") or (not registry_url and (identity_mode == "registry" or len(devices) != 1)):
        raise SystemExit("unit-gate configuration: registry mode and multiple cameras require the Enterprise registry.")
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
    active = set(devices)
    auth = ThreadingHTTPServer(("", 8081), auth_handler(lambda: active, verify_publisher, reader_password, allow_rtmp, allow_srt))
    Thread(target=auth.serve_forever, daemon=True).start()
    relays = {}
    try:
        while not stop.is_set():
            if discovery_url:
                try:
                    active = discover_streams(discovery_url, token, devices)
                except (OSError, ValueError) as error:
                    print(f"unit-gate registry discovery: {type(error).__name__}; check Registry API and service token", flush=True)
            for device in relays.keys() - active:
                thread, halt = relays.pop(device)
                halt.set()
                thread.join()
                print(f"unit-gate route={device} operation=relay_stop", flush=True)
            for device in active - relays.keys():
                halt = Event()
                thread = Thread(target=run_relay, args=(device, reader_password, halt, identity_mode == "sei"))
                relays[device] = thread, halt
                thread.start()
                print(f"unit-gate route={device} operation=relay_start", flush=True)
            if not all(thread.is_alive() for thread, _ in relays.values()):
                raise RuntimeError("unit-gate relay stopped unexpectedly")
            stop.wait(3 if discovery_url else 1)
    finally:
        stop.set()
        auth.shutdown()
        auth.server_close()
        for _, halt in relays.values():
            halt.set()
        for thread, _ in relays.values():
            thread.join()


if __name__ == "__main__":
    main()
