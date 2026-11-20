# compose.yaml

မူရင်းဖိုင်ကို ဖွင့်ရန် [compose.yaml](../../compose.yaml)။

## တာဝန်

SiteGuard containers၊ network၊ ports၊ volumes နဲ့ inference profile ကို စုစည်းတယ်။

## ချိတ်ဆက်ထားတဲ့ဖိုင်များ

- [.env.example](.env.example.md)
- [platform/deploy/Frontend.Dockerfile](platform/deploy/Frontend.Dockerfile.md)
- [platform/worker/Dockerfile](platform/worker/Dockerfile.md)

## ပြင်ပြီး စစ်ဆေးရန်

docker compose --profile inference config --quiet နဲ့ configuration စစ်ပါ။
