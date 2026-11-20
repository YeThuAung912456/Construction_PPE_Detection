# platform/deploy/alerts.yml

မူရင်းဖိုင်ကို ဖွင့်ရန် [platform/deploy/alerts.yml](../../../../platform/deploy/alerts.yml)။

## တာဝန်

Go API သို့မဟုတ် database ပြတ်ခြင်းနဲ့ worker observation မရခြင်းအတွက် alert conditions သတ်မှတ်တယ်။

## ချိတ်ဆက်ထားတဲ့ဖိုင်များ

- [platform/deploy/prometheus.yml](prometheus.yml.md)
- [platform/backend/main.go](../backend/main.go.md)

## ပြင်ပြီး စစ်ဆေးရန်

Threshold ပြောင်းရင် scrape interval နဲ့ worker heartbeat interval ကိုပါ ကြည့်ပါ။
