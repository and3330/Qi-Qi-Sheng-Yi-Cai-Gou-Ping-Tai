-- Additive only; reviewed Publish migration, never runtime/startup execution.
-- 代課代收代付：A 老師請 B 老師代課，A 先把代課費轉給公司，公司再轉給 B。
-- 只新增一張表，不改任何既有資料。⚠ 必須在新版程式上線（Publish）之前執行。
BEGIN;

CREATE TABLE IF NOT EXISTS substitute_records (
 id serial PRIMARY KEY,
 tenant_id integer NOT NULL DEFAULT (current_setting('app.tenant_id'::text))::integer,
 sales_order_id integer NOT NULL REFERENCES sales_orders(id),
 original_teacher_id integer NOT NULL REFERENCES teachers(id),
 substitute_teacher_id integer NOT NULL REFERENCES teachers(id),
 class_date text NOT NULL,
 amount numeric(12,2) NOT NULL CHECK (amount > 0),
 note text,
 receipt_voucher_id integer REFERENCES vouchers(id),
 payment_voucher_id integer REFERENCES vouchers(id),
 created_by text,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS substitute_records_order_idx ON substitute_records(tenant_id, sales_order_id);
CREATE INDEX IF NOT EXISTS substitute_records_original_idx ON substitute_records(tenant_id, original_teacher_id);
CREATE INDEX IF NOT EXISTS substitute_records_substitute_idx ON substitute_records(tenant_id, substitute_teacher_id);
ALTER TABLE substitute_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE substitute_records FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON substitute_records;
CREATE POLICY tenant_isolation ON substitute_records FOR ALL TO public USING (tenant_id = (current_setting('app.tenant_id'::text))::integer) WITH CHECK (tenant_id = (current_setting('app.tenant_id'::text))::integer);
GRANT SELECT,INSERT,UPDATE,DELETE ON substitute_records TO erp_app;
GRANT USAGE,SELECT ON SEQUENCE substitute_records_id_seq TO erp_app;

COMMIT;
