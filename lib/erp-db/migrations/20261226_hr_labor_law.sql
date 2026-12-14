-- Additive only; reviewed Publish migration, never runtime/startup execution.
-- 人事薪資：補齊勞基法相關欄位（加班費分日別、補休、投保薪資、破月、二代健保補充保費、扣繳、喪假親等、以小時請假）。
-- 只新增欄位與一張新表，另把 leaves.total_days 的小數位數放寬（1 小時 = 0.125 天）；不改任何既有資料。
-- 已經開出去的薪資單：新欄位一律是 0／空值，金額不會變。
-- ⚠ 必須在新版程式上線（Publish）之前執行，否則人事相關頁面會讀不到新欄位而出錯。
BEGIN;

-- 員工：申報的投保薪資（勞保／健保／勞退可不同）、每月扣繳稅額
ALTER TABLE employees ADD COLUMN IF NOT EXISTS labor_insured_salary integer;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS health_insured_salary integer;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS pension_insured_salary integer;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS income_tax_withholding integer;

-- 薪資項目：是否為經常性給與（算加班費時薪、特休折發工資要算進去）；既有項目預設「是」
ALTER TABLE salary_components ADD COLUMN IF NOT EXISTS is_regular boolean NOT NULL DEFAULT true;

-- 薪資設定：職災保險費率（%，依行業別，沒填不計算）、補休期限（月，沒填 = 到特休年度最後一天）
ALTER TABLE payroll_settings ADD COLUMN IF NOT EXISTS occupational_accident_rate numeric(6,4);
ALTER TABLE payroll_settings ADD COLUMN IF NOT EXISTS comp_time_expiry_months integer;

-- 打卡：這一天的加班要領加班費（pay）還是換補休（comp）
ALTER TABLE attendance ADD COLUMN IF NOT EXISTS overtime_choice text NOT NULL DEFAULT 'pay';

-- 假單：以小時請假、喪假親屬關係、人資放寬上限的原因
ALTER TABLE leaves ALTER COLUMN total_days TYPE numeric(7,3);
ALTER TABLE leaves ADD COLUMN IF NOT EXISTS total_hours numeric(6,2);
ALTER TABLE leaves ADD COLUMN IF NOT EXISTS relation text;
ALTER TABLE leaves ADD COLUMN IF NOT EXISTS override_reason text;

-- 特休折發工資列在哪一張薪資單
ALTER TABLE leave_grants ADD COLUMN IF NOT EXISTS settled_slip_id integer;

-- 薪資單：獎金、特休／補休折發、補充保費、扣繳、雇主負擔的職災保險與工資墊償基金、計算說明
ALTER TABLE salary_slips ADD COLUMN IF NOT EXISTS bonus integer NOT NULL DEFAULT 0;
ALTER TABLE salary_slips ADD COLUMN IF NOT EXISTS annual_leave_payout integer NOT NULL DEFAULT 0;
ALTER TABLE salary_slips ADD COLUMN IF NOT EXISTS comp_time_payout integer NOT NULL DEFAULT 0;
ALTER TABLE salary_slips ADD COLUMN IF NOT EXISTS supplementary_premium_employee integer NOT NULL DEFAULT 0;
ALTER TABLE salary_slips ADD COLUMN IF NOT EXISTS income_tax_withheld integer NOT NULL DEFAULT 0;
ALTER TABLE salary_slips ADD COLUMN IF NOT EXISTS occupational_insurance_employer integer NOT NULL DEFAULT 0;
ALTER TABLE salary_slips ADD COLUMN IF NOT EXISTS wage_arrears_fund_employer integer NOT NULL DEFAULT 0;
ALTER TABLE salary_slips ADD COLUMN IF NOT EXISTS supplementary_premium_employer integer NOT NULL DEFAULT 0;
ALTER TABLE salary_slips ADD COLUMN IF NOT EXISTS calc_details jsonb;

-- 補休時數帳（勞基法第 32-1 條）
CREATE TABLE IF NOT EXISTS comp_time_entries (
 id serial PRIMARY KEY,
 tenant_id integer NOT NULL DEFAULT (current_setting('app.tenant_id'::text))::integer,
 employee_id integer NOT NULL REFERENCES employees(id),
 attendance_id integer NOT NULL,
 work_date text NOT NULL,
 day_type text NOT NULL,
 minutes integer NOT NULL CHECK (minutes > 0),
 hourly_wage numeric(12,4) NOT NULL,
 rate1 numeric(6,4) NOT NULL,
 rate2 numeric(6,4) NOT NULL,
 expires_on text NOT NULL,
 settled_at timestamptz,
 settled_minutes integer,
 settled_amount integer,
 settled_slip_id integer,
 created_by text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS comp_time_entries_attendance_uniq ON comp_time_entries(tenant_id, attendance_id);
CREATE INDEX IF NOT EXISTS comp_time_entries_employee_idx ON comp_time_entries(tenant_id, employee_id, work_date);
ALTER TABLE comp_time_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE comp_time_entries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON comp_time_entries;
CREATE POLICY tenant_isolation ON comp_time_entries FOR ALL TO public USING (tenant_id = (current_setting('app.tenant_id'::text))::integer) WITH CHECK (tenant_id = (current_setting('app.tenant_id'::text))::integer);
GRANT SELECT,INSERT,UPDATE,DELETE ON comp_time_entries TO erp_app;
GRANT USAGE,SELECT ON SEQUENCE comp_time_entries_id_seq TO erp_app;
COMMIT;
