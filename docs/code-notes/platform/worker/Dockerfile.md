# platform/worker/Dockerfile

မူရင်းဖိုင်ကို ဖွင့်ရန် [platform/worker/Dockerfile](../../../../platform/worker/Dockerfile)။

## တာဝန်

Ubuntu ပေါ် C++ worker compile လုပ်ပြီး လိုအပ်တဲ့ runtime libraries တွေ final image ထဲ ထည့်တယ်။

## ချိတ်ဆက်ထားတဲ့ဖိုင်များ

- [platform/worker/CMakeLists.txt](CMakeLists.txt.md)
- [compose.yaml](../../compose.yaml.md)

## ပြင်ပြီး စစ်ဆေးရန်

ONNX Runtime version ပြောင်းရင် checksum နဲ့ x64/arm64 library paths တို့ကို စစ်ပါ။
