# platform/backend/Dockerfile

မူရင်းဖိုင်ကို ဖွင့်ရန် [platform/backend/Dockerfile](../../../../platform/backend/Dockerfile)။

## တာဝန်

Proto ကနေ Go bindings ထုတ်၊ binary build လုပ်ပြီး unprivileged user နဲ့ run တယ်။

## ချိတ်ဆက်ထားတဲ့ဖိုင်များ

- [platform/backend/go.mod](go.mod.md)
- [platform/proto/incident.proto](../proto/incident.proto.md)

## ပြင်ပြီး စစ်ဆေးရန်

Backend image build နဲ့ /events volume ပေါ် write permission စစ်ပါ။
