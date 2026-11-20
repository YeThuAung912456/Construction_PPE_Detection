# platform/backend/schema.sql

မူရင်းဖိုင်ကို ဖွင့်ရန် [platform/backend/schema.sql](../../../../platform/backend/schema.sql)။

## တာဝန်

Models၊ cameras၊ incidents၊ frame samples နဲ့ settings အတွက် PostgreSQL schema သတ်မှတ်တယ်။

## ချိတ်ဆက်ထားတဲ့ဖိုင်များ

- [platform/backend/main.go](main.go.md)

## ပြင်ပြီး စစ်ဆေးရန်

ရှိပြီးသား volume ပေါ် schema upgrade လုပ်တဲ့အခါ CREATE TABLE IF NOT EXISTS တစ်ခုတည်းနဲ့ columns အသစ် မထည့်နိုင်တာ ထည့်တွက်ပါ။
