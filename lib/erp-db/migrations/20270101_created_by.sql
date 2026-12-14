-- 分錄與收付款單記下「誰建立的」（登入帳號）。舊資料留空，新資料寫入時自動帶入。
ALTER TABLE journal_entries ADD COLUMN IF NOT EXISTS created_by text;
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS created_by text;
