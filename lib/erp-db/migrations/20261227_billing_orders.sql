-- 線上收款改用綠界（老闆 2026-12-06）：預付制，付一期用一期
-- paid_until：已付費可用到哪一天；null 表示沒有期限（免收費或舊資料）
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS paid_until timestamptz;

-- 付款訂單：訂閱費與 AI 點數。trade_no 唯一，付款通知靠它防重複入帳
CREATE TABLE IF NOT EXISTS billing_orders (
  id serial PRIMARY KEY,
  tenant_id integer NOT NULL,
  trade_no text NOT NULL,
  kind text NOT NULL,
  plan text,
  packs integer,
  amount integer NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  provider_trade_no text,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS billing_orders_trade_no_unique ON billing_orders (trade_no);
CREATE INDEX IF NOT EXISTS billing_orders_tenant_idx ON billing_orders (tenant_id, created_at DESC);

-- 跟 tenants、credit_transactions 一樣只給後端擁有者連線使用，不開放給前端金鑰
ALTER TABLE billing_orders ENABLE ROW LEVEL SECURITY;
