# platform/worker/main.cpp

မူရင်းဖိုင်ကို ဖွင့်ရန် [platform/worker/main.cpp](../../../../platform/worker/main.cpp)။

## တာဝန်

RTSP frame ယူ၊ ရွေးထားတဲ့ YOLOX သို့မဟုတ် finalboss YOLO11 model အတွက် input နဲ့ output ကို ပြင်ဆင်၊ PPE rules သုံးပြီး gRPC event နဲ့ observation ပို့တယ်။

## ချိတ်ဆက်ထားတဲ့ဖိုင်များ

- [platform/worker/CMakeLists.txt](CMakeLists.txt.md)
- [platform/proto/incident.proto](../proto/incident.proto.md)
- [platform/training/ppe_exp.py](../training/ppe_exp.py.md)

## ပြင်ပြီး စစ်ဆေးရန်

Model class order၊ YOLOX raw/decoded setting၊ RTSP reconnect နဲ့ JPEG upload ကို စစ်ပါ။ Stream မချိတ်ခင် `--check-model` နဲ့ selected ONNX model ကို inference စမ်းနိုင်ပါတယ်။
