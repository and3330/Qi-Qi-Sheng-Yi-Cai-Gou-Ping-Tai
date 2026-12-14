-- 客戶的付款銀行（老闆 2026-12-01：建立客戶時要能輸入銀行、分行、戶名、帳號）
ALTER TABLE customers ADD COLUMN IF NOT EXISTS bank_name text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS bank_branch text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS bank_account_name text;
ALTER TABLE customers ADD COLUMN IF NOT EXISTS bank_account_number text;
