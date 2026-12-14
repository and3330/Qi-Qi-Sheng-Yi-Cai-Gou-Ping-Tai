-- 供應商的匯款資料（老闆 2026-12-09）：付款時要匯到哪個銀行、銀行代碼、帳號。
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS bank_name text;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS bank_code text;
ALTER TABLE suppliers ADD COLUMN IF NOT EXISTS bank_account_number text;
