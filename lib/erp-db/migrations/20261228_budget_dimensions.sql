-- 預算可以分部門、分專案（每個月、每個科目各一筆）
-- 原本的預算列 department_id、project_id 都是空的，代表「全公司」的預算，數字不變。
-- 沒有新增資料表：budgets 原本就已啟用租戶隔離（見 20261115_erp_core_upgrade.sql），新欄位沿用同一條政策與授權。
BEGIN;

ALTER TABLE budgets ADD COLUMN IF NOT EXISTS department_id integer;
ALTER TABLE budgets ADD COLUMN IF NOT EXISTS project_id integer;

-- 舊的唯一鍵是「年度＋科目＋月份」一筆；現在同一個科目、同一個月，全公司、每個部門、每個專案可以各有一筆。
-- 先建新的再拿掉舊的，中間不會有沒有唯一鍵保護的空窗。
CREATE UNIQUE INDEX IF NOT EXISTS budgets_scope_unique
  ON budgets(tenant_id, fiscal_year, account_id, month, COALESCE(department_id, 0), COALESCE(project_id, 0));
DROP INDEX IF EXISTS budgets_year_account_month_unique;

COMMIT;
