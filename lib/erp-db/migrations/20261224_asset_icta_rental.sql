-- 租借用品（桌遊）改放資產登記冊（老闆 2026-12-02）：資產上存 ICTA PRO 的租借現況。只加一個可以是空的欄位
ALTER TABLE assets ADD COLUMN IF NOT EXISTS icta_rental jsonb;
