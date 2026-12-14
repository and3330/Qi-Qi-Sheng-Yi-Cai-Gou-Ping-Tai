-- Additive only; reviewed Publish migration, never runtime/startup execution.
-- 網銀整批付款檔（老闆 2026-12-10）：ERP 直接產出國泰世華整批付款的上傳檔。
-- 1. 講師加「銀行通匯代碼」（7 碼：銀行 3 碼＋分行 4 碼）；供應商原本就有 bank_code。
-- 2. 新增「公司付款帳戶」：整批付款檔每一行都要帶付款人的代碼、帳號、統編、戶名。
-- 3. 員工加薪資匯款帳戶（銀行名稱、通匯代碼、帳號、戶名），薪資單與員工的服務費才能進整批付款檔。
-- 只新增欄位與一張表，不改任何既有資料。⚠ 必須在新版程式上線（Publish）之前執行。
BEGIN;

ALTER TABLE teachers ADD COLUMN IF NOT EXISTS bank_code text;

ALTER TABLE employees ADD COLUMN IF NOT EXISTS bank_name text;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS bank_code text;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS bank_account_number text;
ALTER TABLE employees ADD COLUMN IF NOT EXISTS bank_account_name text;

CREATE TABLE IF NOT EXISTS bank_payer_accounts (
 id serial PRIMARY KEY,
 tenant_id integer NOT NULL DEFAULT (current_setting('app.tenant_id'::text))::integer,
 label text NOT NULL,
 bank_code text NOT NULL,
 account_number text NOT NULL,
 tax_id text NOT NULL,
 account_name text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS bank_payer_accounts_tenant_idx ON bank_payer_accounts(tenant_id);
ALTER TABLE bank_payer_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_payer_accounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON bank_payer_accounts;
CREATE POLICY tenant_isolation ON bank_payer_accounts FOR ALL TO public USING (tenant_id = (current_setting('app.tenant_id'::text))::integer) WITH CHECK (tenant_id = (current_setting('app.tenant_id'::text))::integer);
GRANT SELECT,INSERT,UPDATE,DELETE ON bank_payer_accounts TO erp_app;
GRANT USAGE,SELECT ON SEQUENCE bank_payer_accounts_id_seq TO erp_app;

COMMIT;
