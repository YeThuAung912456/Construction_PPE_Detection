# platform/worker/CMakeLists.txt

မူရင်းဖိုင်ကို ဖွင့်ရန် [platform/worker/CMakeLists.txt](../../../../platform/worker/CMakeLists.txt)။

## တာဝန်

C++20 build၊ C++ gRPC bindings generation နဲ့ GStreamer/OpenCV/ONNX Runtime linking သတ်မှတ်တယ်။

## ချိတ်ဆက်ထားတဲ့ဖိုင်များ

- [platform/worker/main.cpp](main.cpp.md)
- [platform/proto/incident.proto](../proto/incident.proto.md)
- [platform/worker/Dockerfile](Dockerfile.md)

## ပြင်ပြီး စစ်ဆေးရန်

Docker worker image build လုပ်ပြီး protobuf generation နဲ့ link step အောင်တာ စစ်ပါ။
