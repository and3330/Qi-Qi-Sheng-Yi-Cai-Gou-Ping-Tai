-- Additive only; reviewed Publish migration, never runtime/startup execution.
-- 補卡申請（老闆 2026-12-09）：員工忘記打卡時自己送申請，主管或人資核准後才寫進打卡紀錄。
-- 只新增一張表，不改任何既有資料。⚠ 必須在新版程式上線（Publish）之前執行。
BEGIN;

CREATE TABLE IF NOT EXISTS punch_requests (
 id serial PRIMARY KEY,
 tenant_id integer NOT NULL DEFAULT (current_setting('app.tenant_id'::text))::integer,
 employee_id integer NOT NULL REFERENCES employees(id),
 date text NOT NULL,
 check_in text,
 check_out text,
 reason text NOT NULL,
 status text NOT NULL DEFAULT 'Pending',
 requested_by text,
 reviewed_by text,
 reviewed_at timestamptz,
 review_note text,
 attendance_id integer,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS punch_requests_employee_idx ON punch_requests(tenant_id, employee_id, date);
CREATE INDEX IF NOT EXISTS punch_requests_status_idx ON punch_requests(tenant_id, status);
ALTER TABLE punch_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE punch_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tenant_isolation ON punch_requests;
CREATE POLICY tenant_isolation ON punch_requests FOR ALL TO public USING (tenant_id = (current_setting('app.tenant_id'::text))::integer) WITH CHECK (tenant_id = (current_setting('app.tenant_id'::text))::integer);
GRANT SELECT,INSERT,UPDATE,DELETE ON punch_requests TO erp_app;
GRANT USAGE,SELECT ON SEQUENCE punch_requests_id_seq TO erp_app;

COMMIT;
