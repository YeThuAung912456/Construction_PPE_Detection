import json
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from threading import Thread
import unittest

from publisher_auth import registry_verifier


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
