-- NFC 貼紙打卡：每個打卡地點可以有一組貼紙代碼；出勤紀錄記下是用什麼方式打的卡。
ALTER TABLE clock_in_locations ADD COLUMN IF NOT EXISTS nfc_token text;
CREATE UNIQUE INDEX IF NOT EXISTS clock_in_locations_nfc_token_uniq ON clock_in_locations (nfc_token) WHERE nfc_token IS NOT NULL;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS check_in_method text;
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS check_out_method text;
