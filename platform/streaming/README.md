# CCTV Unit ID proof of concept

The Enterprise Starter ZIP proposes embedding a device ID in H.264 and checking that it matches a registered publisher before exposing video. This directory tests the metadata contract offline. The current SiteGuard stack uses Go and React, while the starter describes a fresh FastAPI and Next.js application. A stack migration would require a separate decision.

`unit_id.py` accepts one complete Annex B access unit and reads H.264 unregistered user-data SEI. The caller supplies the schema UUID and the unit ID associated with the authenticated publisher. The proof of concept uses a provisional JSON shape with the fields `v` and `unit_id`. Version `1` and IDs such as `CCTV-000001` are supported. Missing, malformed, conflicting, and mismatched identities raise `IdentityError`. The test UUID is for fixtures and the production UUID is still open.

Run from the repository root with Python 3.10 or newer.

```sh
python -m unittest discover -s platform/streaming -v
```

The tests build synthetic encoded bytes for two IDs and exercise separate registry bindings, mixed start codes, repeated messages, malformed payloads, and mismatches. The parser has no third-party dependencies.

To verify relay interoperability, start Docker with the MediaMTX `1.12.3` and `1.12.3-ffmpeg` images available, then run `python platform/streaming/check_relay.py`. The test creates its own internal network, runs two synthetic publishers, and removes the test containers and network on exit. Each publisher loops a fixture with SEI on every keyframe so late readers receive an identity. The test passed for both paths and rejected the wrong registry ID on each path.

For live ingress, assemble H.264 access units before decoding and verify that the camera encoder preserves and repeats the SEI. The live stream manager must authenticate the publisher, resolve its registry ID, quarantine publishers until validation succeeds, enforce a duplicate-session policy, and reset identity state on reconnect. The relay test supplies the registry ID directly to the parser.

Camera model, SoC, vendor SDK, outbound publishing capability, and metadata insertion remain unverified. The starter's 50-camera target implies 200 Mbps of nominal payload before transport overhead. Treat that as a sizing input until the target and workload are confirmed.
