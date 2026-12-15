import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
import unittest
from unittest.mock import patch

from publisher_auth import authorize, discover_streams, registry_verifier


class IngressAuthorizationTest(unittest.TestCase):
    def test_discovery_keeps_static_routes_and_takes_earliest_enabled_channels(self):
        channels = ["CH-" + format(index, "032x") for index in range(16)]
        with patch("publisher_auth.urlopen") as open_registry:
            response = open_registry.return_value.__enter__.return_value
            response.read.return_value = json.dumps([{"stream_id": channel} for channel in channels]).encode()
            active = discover_streams("http://registry.test/internal/channels", "test-token", ["CCTV-000001"])
            self.assertEqual(active, {"CCTV-000001", *channels[:15]})
            request = open_registry.call_args.args[0]
            self.assertEqual(request.get_header("Authorization"), "Bearer test-token")
            response.read.return_value = b'[{"stream_id":"CCTV-000002"}]'
            with self.assertRaises(ValueError):
                discover_streams("http://registry.test/internal/channels", "test-token", ["CCTV-000001"])

    def test_registered_channel_binds_transport_and_publisher_name(self):
        stream = "CH-" + "1" * 32
        request = dict(path=stream, user=stream, action="publish", protocol="rtmp", password="publisher-secret")
        calls = []

        def verify(*arguments):
            calls.append(arguments)
            return arguments == (stream, "publisher-secret", "rtmp")

        self.assertFalse(authorize(request, {stream}, verify, "reader-secret"))
        self.assertFalse(authorize({**request, "user": "100000001"}, {stream}, verify, "reader-secret", allow_rtmp=True))
        self.assertEqual(calls, [])
        self.assertTrue(authorize(request, {stream}, verify, "reader-secret", allow_rtmp=True))
        self.assertFalse(authorize({**request, "protocol": "srt"}, {stream}, verify, "reader-secret", allow_srt=True))
        self.assertEqual(calls[0], (stream, "publisher-secret", "rtmp"))

    def test_publisher_protocol_role_and_unit_are_bound_to_registry_credentials(self):
        unit = "CCTV-000001"
        devices = {unit, "CCTV-000002"}
        def verify(device, password):
            return (device, password) == (unit, "publisher-secret")

        publish = dict(action="publish", user=unit, path=unit, password="publisher-secret")
        self.assertTrue(authorize(dict(publish, protocol="rtsp"), devices, verify, "relay-secret"))
        for protocol, flag in [("rtmp", "allow_rtmp"), ("srt", "allow_srt")]:
            self.assertFalse(authorize(dict(publish, protocol=protocol), devices, verify, "relay-secret"))
            self.check_disabled_and_invalid_publishers(protocol, flag, publish, devices, verify)

    def check_disabled_and_invalid_publishers(self, protocol, flag, publish, devices, verify):
        unit = publish["path"]
        for changes, allowed in [
            ({}, True),
            ({"password": "wrong"}, False),
            ({"path": "CCTV-000002"}, False),
            ({"path": "approved_" + unit}, False),
            ({"action": "read"}, False),
            ({"user": "unit-gate", "password": "relay-secret"}, False),
            ({"path": []}, False),
        ]:
            with self.subTest(changes=changes):
                request = dict(publish, protocol=protocol) | changes
                self.assertEqual(authorize(request, devices, verify, "relay-secret", **{flag: True}), allowed)

    def test_only_the_private_rtsp_reader_can_read_ingress(self):
        unit = "CCTV-000001"
        request = dict(action="read", path=unit, user="unit-gate", password="relay-secret")
        for protocol, expected in [("rtsp", True), ("rtmp", False), ("srt", False), ("hls", False)]:
            self.assertEqual(
                authorize(dict(request, protocol=protocol), {unit}, lambda *_: True, "relay-secret",
                          allow_rtmp=True, allow_srt=True),
                expected,
            )


class RegistryVerificationTest(unittest.TestCase):
    def test_registry_accepts_matching_credentials_and_rejects_others(self):
        class Registry(BaseHTTPRequestHandler):
            def do_POST(self):
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                accepted = (
                    self.path == "/internal/publisher/verify"
                    and self.headers.get("Authorization") == "Bearer test-token"
                    and body == {"unit_id": "CCTV-000001", "password": "test-password"}
                )
                self.send_response(204 if accepted else 403)
                self.end_headers()

            def log_message(self, *_args):
                pass

        with ThreadingHTTPServer(("127.0.0.1", 0), Registry) as server:
            thread = Thread(target=server.serve_forever)
            thread.start()
            url = f"http://127.0.0.1:{server.server_port}/internal/publisher/verify"
            verify = registry_verifier(url, "test-token")
            try:
                self.assertTrue(verify("CCTV-000001", "test-password"))
                self.assertFalse(verify("CCTV-000001", "wrong"))
                self.assertFalse(verify("CCTV-000002", "test-password"))
                self.assertFalse(registry_verifier(url, "wrong")("CCTV-000001", "test-password"))
            finally:
                server.shutdown()
                thread.join()
        self.assertFalse(verify("CCTV-000001", "test-password"))
