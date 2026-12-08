# CCTV Unit ID streaming

## Unit ID camera setup

Enterprise registry mode supports direct RTSP publishing with a Unit ID and password and accepts standard H.264. For setup, see [Enterprise ingress](../../enterprise/README.md#enterprise-registry-with-siteguard-rtsp-ingress). The instructions below describe the single-camera SEI configuration.

ဒီ mode မှာ camera က SiteGuard ဆီ RTSP publish လုပ်ပါတယ်။ Camera IP ကို SiteGuard ရဲ့ `CAMERA_SOURCE` မှာ ထည့်စရာ မလိုပါဘူး။ Deployment တစ်ခုမှာ Unit ID တစ်ခုကို သတ်မှတ်ထားပါတယ်။

1. Root `.env` မှာ `UNIT_ID=CCTV-000001`၊ `UNIT_PUBLISH_BIND` အတွက် **SiteGuard run ထားတဲ့ PC ရဲ့ ယုံကြည်ရတဲ့ LAN interface IP** နဲ့ `UNIT_PUBLISH_PASSWORD` အတွက် အနည်းဆုံး 16 characters ပါတဲ့ သီးသန့် password ထည့်ပါ။ `UNIT_PUBLISH_PORT` မထည့်ရင် `8554` သုံးပါတယ်။
2. Docker Desktop စပြီး project root ကနေ run ပါ။

   ```powershell
   docker compose -f compose.yaml -f compose.unit-id.yaml --profile inference up --build -d
   ```

3. RTSP publish လုပ်နိုင်တဲ့ camera/encoder မှာ destination ကို `rtsp://CCTV-000001:PASSWORD@SITEGUARD_SERVER:8554/CCTV-000001` သတ်မှတ်ပါ။ Publisher username၊ URL path နဲ့ embedded Unit ID တို့ မှန်ကန်စွာ ကိုက်ညီဖို့ လိုပါတယ်။
4. Encoder က H.264 SEI `user_data_unregistered` ထဲ UUID `5db432d0-4cd9-48c6-ae98-0000014c312b` နောက်မှာ UTF-8 `{"v":1,"unit_id":"CCTV-000001"}` ပို့ရပါမယ်။ Metadata ကို keyframe တိုင်း ထည့်ပါ။ Gate က matching ID တွေ့ပြီး keyframe ရမှ stream ထုတ်ပေးပါတယ်။ ID မှားရင် သို့မဟုတ် 15 စက္ကန့်အတွင်း ID အသစ် မတွေ့ရင် approved stream ကို ပိတ်ပါတယ်။
5. **Live Monitoring** မှာ Unit ID နဲ့ camera record ပေါ်လာပါမယ်။ Gate အခြေအနေကို `docker compose -f compose.yaml -f compose.unit-id.yaml logs --tail 30 unit-gate` နဲ့ ကြည့်ပါ။

ရပ်ဖို့ `docker compose -f compose.yaml -f compose.unit-id.yaml --profile inference stop` သုံးပါ။

လက်ရှိ IP Webcam က RTSP reader တွေအတွက် server အဖြစ် အသုံးပြုထားတာပါ။ အဲဒီ device က outbound publish နဲ့ SEI ထည့်တာကို လုပ်နိုင်မနိုင် စက်ပေါ်မှာ စစ်ရပါမယ်။ လိုအပ်ရင် outbound encoder သုံးပါ။ Ingress port ကို ယုံကြည်ရတဲ့ network မှာသာ ဖွင့်ပါ။ Dashboard က approved streams ကို ရှိပြီးသား MediaMTX ကနေ ဖတ်ပါတယ်။

## Protocol and verification

The Enterprise Starter ZIP proposes embedding a device ID in H.264 and checking that it matches a registered publisher before exposing video. This directory tests the metadata contract offline. The current SiteGuard stack uses Go and React, while the starter describes a fresh FastAPI and Next.js application. A stack migration would require a separate decision.

`unit_id.py` accepts one complete Annex B access unit and reads H.264 unregistered user-data SEI. The caller supplies the schema UUID and the unit ID associated with the authenticated publisher. The deployment uses the version `1` JSON fields `v` and `unit_id`, with IDs such as `CCTV-000001`. Missing, malformed, conflicting, and mismatched identities raise `IdentityError`. The gate and publishers must use the same schema UUID.

Run from the repository root with Python 3.10 or newer.

```sh
python -m unittest discover -s platform/streaming -v
```

The tests build synthetic encoded bytes for two IDs and exercise separate registry bindings, mixed start codes, repeated messages, malformed payloads, and mismatches. The parser has no third-party dependencies.

To verify relay interoperability, start Docker with the MediaMTX `1.12.3` and `1.12.3-ffmpeg` images available, then run `python platform/streaming/check_relay.py`. The test creates its own internal network, runs two synthetic publishers, and removes the test containers and network on exit. Each publisher loops a fixture with SEI on every keyframe so late readers receive an identity. The test passed for both paths and rejected the wrong registry ID on each path.

In Unit ID mode, a private H.264 gate reads access units from a separate MediaMTX ingress. The ingress binds the configured publisher credentials to that Unit ID and refuses a second publisher on the same path. The gate has a separate, ephemeral read credential. It resets identity on reconnect and forwards approved access units to the existing MediaMTX service without re-encoding. The offline relay test supplies the registry ID directly to the parser.

An isolated Compose run verified that a wrong password and a mismatched embedded ID never produced an approved HLS playlist. A matching publisher produced HLS and worker observations under its Unit ID. The approved feed closed after the publisher disconnected.

Camera model, SoC, vendor SDK, outbound publishing capability, and metadata insertion remain unverified. The starter's 50-camera target implies 200 Mbps of nominal payload before transport overhead. Treat that as a sizing input until the target and workload are confirmed.
