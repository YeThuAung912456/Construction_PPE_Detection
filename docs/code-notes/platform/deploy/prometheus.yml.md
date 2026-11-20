# platform/deploy/prometheus.yml

မူရင်းဖိုင်ကို ဖွင့်ရန် [platform/deploy/prometheus.yml](../../../../platform/deploy/prometheus.yml)။

## တာဝန်

Go metrics scrape target၊ alert rules နဲ့ Alertmanager destination သတ်မှတ်တယ်။

## ချိတ်ဆက်ထားတဲ့ဖိုင်များ

- [platform/backend/main.go](../backend/main.go.md)
- [platform/deploy/alerts.yml](alerts.yml.md)
- [platform/deploy/alertmanager.yml](alertmanager.yml.md)

## ပြင်ပြီး စစ်ဆေးရန်

Prometheus targets မှာ Go scrape အောင်တာနဲ့ database metric တန်ဖိုး စစ်ပါ။
