-- 收付款單對象可以是老師（老闆 2026-11-19：收款單、付款單的對象要能選客戶、供應商、員工、老師）
ALTER TABLE vouchers ADD COLUMN IF NOT EXISTS teacher_id integer;
