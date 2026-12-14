-- Reviewed Publish migration, never runtime/startup execution.
-- 服務費的對象可以是供應商（老闆 2026-12-09）：原本的檢查只准老師、員工，神洋送來的供應商服務費會被擋。
-- 只放寬檢查條件，不改任何既有資料。
BEGIN;
ALTER TABLE service_fees DROP CONSTRAINT IF EXISTS service_fees_payee_type_check;
ALTER TABLE service_fees ADD CONSTRAINT service_fees_payee_type_check CHECK (payee_type = ANY (ARRAY['teacher'::text, 'employee'::text, 'supplier'::text]));
COMMIT;
