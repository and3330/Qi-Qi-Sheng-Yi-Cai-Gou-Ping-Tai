-- Additive only; reviewed Publish migration, never runtime/startup execution.
-- 服務費分次匯款（老闆 2026-12-09）：單筆轉帳有上限，一筆服務費要分好幾次匯。
-- 代扣稅款與補充保費照整筆金額算，在第一次匯款時扣；每次匯款各開一張傳票。
-- 只新增一張表，不改任何既有資料。⚠ 必須在新版程式上線（Publish）之前執行。
BEGIN;

CREATE TABLE IF NOT EXISTS service_fee_payments (
 id serial PRIMARY KEY,
 tenant_id integer NOT NULL DEFAULT (current_setting('app.tenant_id'::text))::integer,
 service_fee_id integer NOT NULL REFERENCES service_fees(id),
 seq integer NOT NULL,
 due_date text NOT NULL,
 amount numeric(12,2) NOT NULL CHECK (amount > 0),
 withholding_tax numeric(12,2) NOT NULL DEFAULT 0,
 nhi_supplement numeric(12,2) NOT NULL DEFAULT 0,
 status text NOT NULL DEFAULT 'Planned',
 paid_date text,
 journal_entry_id integer,
 paid_by text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS service_fee_payments_seq_unique ON service_fee_payments(tenant_id, service_fee_id, seq);
ALTER TABLE service_fee_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE service_fee_payments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON service_fee_payments;
CREATE POLICY tenant_isolation ON service_fee_payments FOR ALL TO public USING (tenant_id = (current_setting('app.tenant_id'::text))::integer) WITH CHECK (tenant_id = (current_setting('app.tenant_id'::text))::integer);
GRANT SELECT,INSERT,UPDATE,DELETE ON service_fee_payments TO erp_app;
GRANT USAGE,SELECT ON SEQUENCE service_fee_payments_id_seq TO erp_app;

COMMIT;
