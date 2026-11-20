# platform/backend/main.go

မူရင်းဖိုင်ကို ဖွင့်ရန် [platform/backend/main.go](../../../../platform/backend/main.go)။

## တာဝန်

HTTP dashboard API၊ PostgreSQL queries၊ gRPC event ingestion နဲ့ JPEG ပြန်ပေးတဲ့ route တွေကို ကိုင်တယ်။

## ချိတ်ဆက်ထားတဲ့ဖိုင်များ

- [platform/backend/schema.sql](schema.sql.md)
- [platform/proto/incident.proto](../proto/incident.proto.md)
- [frontend/dashboard/openapi.mock.json](../../frontend/dashboard/openapi.mock.json.md)

## ပြင်ပြီး စစ်ဆေးရန်

Event ID တစ်ခုကို ထပ်ပို့ပြီး incident တစ်ကြောင်းပဲ သိမ်းတာနဲ့ snapshot ဖွင့်နိုင်တာ စစ်ပါ။
