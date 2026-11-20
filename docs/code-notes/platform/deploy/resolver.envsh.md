# platform/deploy/resolver.envsh

မူရင်းဖိုင်ကို ဖွင့်ရန် [platform/deploy/resolver.envsh](../../../../platform/deploy/resolver.envsh)။

## တာဝန်

Container resolver ကို /etc/resolv.conf ကနေဖတ်ပြီး Nginx template ထဲ သုံးဖို့ export လုပ်တယ်။

## ချိတ်ဆက်ထားတဲ့ဖိုင်များ

- [platform/deploy/nginx.conf](nginx.conf.md)
- [platform/deploy/Frontend.Dockerfile](Frontend.Dockerfile.md)

## ပြင်ပြီး စစ်ဆေးရန်

Proxy က backend နဲ့ mediamtx service names resolve လုပ်နိုင်တာ စစ်ပါ။
