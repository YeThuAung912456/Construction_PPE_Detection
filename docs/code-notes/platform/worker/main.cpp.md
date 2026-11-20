# platform/worker/main.cpp

မူရင်းဖိုင်ကို ဖွင့်ရန် [platform/worker/main.cpp](../../../../platform/worker/main.cpp)။

## တာဝန်

RTSP frame ယူ၊ YOLOX output decode လုပ်၊ PPE rules သုံးပြီး gRPC event နဲ့ observation ပို့တယ်။

## ချိတ်ဆက်ထားတဲ့ဖိုင်များ

- [platform/worker/CMakeLists.txt](CMakeLists.txt.md)
- [platform/proto/incident.proto](../proto/incident.proto.md)
- [platform/training/ppe_exp.py](../training/ppe_exp.py.md)

## ပြင်ပြီး စစ်ဆေးရန်

Model class order၊ raw/decoded setting၊ RTSP reconnect နဲ့ JPEG upload ကို စစ်ပါ။
