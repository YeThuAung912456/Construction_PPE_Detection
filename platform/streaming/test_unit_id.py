import json
import unittest
from uuid import UUID

from unit_id import IdentityError, validate_unit_id


SCHEMA_UUID = UUID("5db432d0-4cd9-48c6-ae98-0000014c312b")
START = b"\x00\x00\x00\x01"
FIRST, SECOND = "CCTV-000001", "CCTV-000002"


def _escaped(data):
    out = bytearray()
    zeros = 0
    for byte in data:
        if zeros == 2 and byte <= 3:
            out.append(3)
            zeros = 0
        out.append(byte)
        zeros = zeros + 1 if byte == 0 else 0
    return bytes(out)


def _header_value(value):
    return b"\xff" * (value // 255) + bytes([value % 255])


def _message(kind, payload):
    return _header_value(kind) + _header_value(len(payload)) + payload


def _sei(*messages):
    return START + b"\x06" + _escaped(b"".join(messages) + b"\x80")


def _identity(unit_id=FIRST, *, uuid=SCHEMA_UUID, payload=None):
    if payload is None:
        payload = json.dumps({"v": 1, "unit_id": unit_id}).encode()
    return _message(5, uuid.bytes + payload)


class UnitIdTest(unittest.TestCase):
    def validate(self, data, unit_id=FIRST):
        return validate_unit_id(data, schema_uuid=SCHEMA_UUID, registered_unit_id=unit_id)

    def test_two_stream_ids_and_separate_registry_bindings(self):
        for identity in (FIRST, SECOND):
            with self.subTest(identity=identity):
                stream = START + b"\x09\xf0" + _sei(_identity(identity))
                self.assertEqual(self.validate(stream, identity), identity)

    def test_mixed_start_codes_and_zero_padding(self):
        stream = b"\x00" + _sei(_identity())[1:] + b"\x00\x00\x01\x65\x88\x00"
        self.assertEqual(self.validate(stream), FIRST)

    def test_repeated_identity_and_unrelated_extended_sei(self):
        foreign = _identity(SECOND, uuid=UUID(int=1), payload=b"x" * 300)
        stream = _sei(_message(260, b"x" * 260), foreign, _identity()) + _sei(_identity())
        self.assertEqual(self.validate(stream), FIRST)

    def test_conflicting_ids(self):
        with self.assertRaisesRegex(IdentityError, "conflicting unit IDs"):
            self.validate(_sei(_identity(), _identity(SECOND)))

    def test_registry_mismatch(self):
        with self.assertRaisesRegex(IdentityError, "does not match registry"):
            self.validate(_sei(_identity()), SECOND)

    def test_ffmpeg_string_terminator(self):
        payload = b'{"v":1,"unit_id":"CCTV-000001"}\x00'
        self.assertEqual(self.validate(_sei(_identity(payload=payload))), FIRST)
        with self.assertRaises(IdentityError):
            self.validate(_sei(_identity(payload=payload + b"\x00")))

    def test_invalid_registry_id(self):
        with self.assertRaisesRegex(IdentityError, "invalid registry identity"):
            self.validate(_sei(_identity()), "../camera")

    def test_missing_metadata(self):
        for stream in (START + b"\x65\x88", _sei(_identity(uuid=UUID(int=1)))):
            with self.subTest(stream=stream):
                with self.assertRaisesRegex(IdentityError, "unit ID missing"):
                    self.validate(stream)

    def test_malformed_framing(self):
        for stream in (
            b"raw",
            b"garbage" + _sei(_identity()),
            START,
            START + b"\x86\x80",
            START + b"\x06\x00\x00\x03\x04\x80",
            START + b"\x06\xff\x80",
            START + b"\x06\x05\x20\x80",
            START + b"\x06\x05\x00",
            _sei(_message(5, b"short")),
        ):
            with self.subTest(stream=stream):
                with self.assertRaises(IdentityError):
                    self.validate(stream)

    def test_invalid_payloads(self):
        for payload in (
            b"\xff",
            b"{}",
            b"[]",
            b'{"v":true,"unit_id":"CCTV-000001"}',
            b'{"v":2,"unit_id":"CCTV-000001"}',
            b'{"v":1,"unit_id":"CCTV-1"}',
            b'{"v":1,"unit_id":"CCTV-000001","unit_id":"CCTV-000002"}',
            b" " * 129,
        ):
            with self.subTest(payload=payload):
                with self.assertRaises(IdentityError):
                    self.validate(_sei(_identity(payload=payload)))


if __name__ == "__main__":
    unittest.main()
