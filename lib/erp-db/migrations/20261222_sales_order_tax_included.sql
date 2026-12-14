-- 銷售訂單的單價是稅內還是稅外（老闆 2026-12-01）。既有的單一律當稅內，金額不變
ALTER TABLE sales_orders ADD COLUMN IF NOT EXISTS tax_included boolean NOT NULL DEFAULT true;
