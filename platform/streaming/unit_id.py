"""Read a provisional SiteGuard unit ID from a bounded Annex B access unit."""

import json
import re
from uuid import UUID

MAX_ACCESS_UNIT = 16 * 1024 * 1024
MAX_UNIT_PAYLOAD = 128
START_CODE = re.compile(rb"\x00\x00\x01")
UNIT_ID = re.compile(r"CCTV-[0-9]{6}")


class IdentityError(ValueError):
    """The encoded identity cannot be accepted."""


class IdentityMissing(IdentityError):
    """No metadata for this schema was present in the access unit."""


def _nals(data: bytes):
    start = None
    for match in START_CODE.finditer(data):
        if start is None and any(data[:match.start()]):
            raise IdentityError("invalid Annex B prefix")
        if start is not None:
            yield data[start:match.start()].rstrip(b"\x00")
        start = match.end()
    if start is None:
        raise IdentityError("Annex B start code required")
    yield data[start:].rstrip(b"\x00")


def _rbsp(data: bytes) -> bytes:
    result = bytearray()
    zeros = 0
    for index, byte in enumerate(data):
        if zeros == 2:
            if byte == 3:
                if index + 1 == len(data) or data[index + 1] > 3:
                    raise IdentityError("invalid emulation-prevention byte")
                zeros = 0
                continue
            if byte < 3:
                raise IdentityError("unescaped RBSP bytes")
        result.append(byte)
        zeros = zeros + 1 if byte == 0 else 0
    return bytes(result)


def _sei_value(data: bytes, offset: int, end: int) -> tuple[int, int]:
    value = 0
    while offset < end:
        byte = data[offset]
        offset += 1
        value += byte
        if byte != 255:
            return value, offset
    raise IdentityError("truncated SEI header")


def _sei_messages(data: bytes):
    rbsp = _rbsp(data)
    if not rbsp or rbsp[-1] != 0x80:
        raise IdentityError("invalid SEI trailing bits")
    end = len(rbsp) - 1
    offset = 0
    while offset < end:
        kind, offset = _sei_value(rbsp, offset, end)
        size, offset = _sei_value(rbsp, offset, end)
        if size > end - offset:
            raise IdentityError("truncated SEI payload")
        yield kind, rbsp[offset:offset + size]
        offset += size


def _unique_keys(pairs):
    values = dict(pairs)
    if len(values) != len(pairs):
        raise IdentityError("duplicate identity field")
    return values


def _parse_unit_id(payload: bytes) -> str:
    # FFmpeg's h264_metadata string includes one terminating NUL in the SEI.
    payload = payload.removesuffix(b"\x00")
    if not 0 < len(payload) <= MAX_UNIT_PAYLOAD:
        raise IdentityError("invalid identity payload size")
    try:
        data = json.loads(payload.decode("utf-8"), object_pairs_hook=_unique_keys)
    except (UnicodeError, json.JSONDecodeError) as exc:
        raise IdentityError("invalid identity JSON") from exc
    if (
        not isinstance(data, dict)
        or data.keys() != {"v", "unit_id"}
        or type(data["v"]) is not int
        or data["v"] != 1
        or not isinstance(data["unit_id"], str)
        or UNIT_ID.fullmatch(data["unit_id"]) is None
    ):
        raise IdentityError("unsupported identity schema")
    return data["unit_id"]


def validate_unit_id(
    access_unit: bytes, *, schema_uuid: UUID, registered_unit_id: str
) -> str:
    """Compare encoded metadata with a registry identity supplied by the caller.

    The caller must authenticate the publisher before looking up its registry ID.
    """
    if UNIT_ID.fullmatch(registered_unit_id) is None:
        raise IdentityError("invalid registry identity")
    if not 0 < len(access_unit) <= MAX_ACCESS_UNIT:
        raise IdentityError("invalid access-unit size")
    identities = set()
    for nal in _nals(access_unit):
        if not nal or nal[0] & 0x80:
            raise IdentityError("invalid NAL header")
        if nal[0] & 0x1F != 6:
            continue
        for kind, payload in _sei_messages(nal[1:]):
            if kind != 5:
                continue
            if len(payload) < 16:
                raise IdentityError("truncated SEI UUID")
            if payload[:16] == schema_uuid.bytes:
                identities.add(_parse_unit_id(payload[16:]))
    if not identities:
        raise IdentityMissing("unit ID missing")
    if len(identities) > 1:
        raise IdentityError("conflicting unit IDs")
    if registered_unit_id not in identities:
        raise IdentityError("unit ID does not match registry")
    return registered_unit_id
