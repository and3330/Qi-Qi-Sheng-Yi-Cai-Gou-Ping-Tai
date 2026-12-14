-- 跟 ICTA PRO 租借連動的用品：存那邊的狀態、數量、誰借走（老闆 2026-12-02）。只加一個可以是空的欄位
ALTER TABLE items ADD COLUMN IF NOT EXISTS icta_rental jsonb;
