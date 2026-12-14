-- Additive only; reviewed Publish migration, never runtime/startup execution.
-- 代課登記同步到 ICTA PRO（講師平台）：記下送出結果（成功、失敗原因、對方編號、有沒有通知到）。只加一欄，既有資料不變。
-- ⚠ 必須在新版程式上線（Publish）之前執行。
BEGIN;
ALTER TABLE substitute_records ADD COLUMN IF NOT EXISTS icta_sync jsonb;
COMMIT;
