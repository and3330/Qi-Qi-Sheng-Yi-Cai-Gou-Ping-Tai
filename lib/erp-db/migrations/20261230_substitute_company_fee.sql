-- Additive only; reviewed Publish migration, never runtime/startup execution.
-- 代課代收代付：公司有時會從代課費留一部分（不一定有）。只加一欄，預設 0，既有資料不變。
-- ⚠ 必須在新版程式上線（Publish）之前執行。
BEGIN;
ALTER TABLE substitute_records ADD COLUMN IF NOT EXISTS company_fee numeric(12,2) NOT NULL DEFAULT 0 CHECK (company_fee >= 0 AND company_fee < amount);
COMMIT;
