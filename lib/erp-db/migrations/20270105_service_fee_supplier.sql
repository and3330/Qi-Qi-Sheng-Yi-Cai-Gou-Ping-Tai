-- Additive only; reviewed Publish migration, never runtime/startup execution.
-- 服務費的領款人可以是供應商（老闆 2026-12-09：神洋的主播建在供應商，不建在老師）。
-- 只新增一個欄位，不改任何既有資料。⚠ 必須在新版程式上線（Publish）之前執行。
ALTER TABLE service_fees ADD COLUMN IF NOT EXISTS supplier_id integer;
