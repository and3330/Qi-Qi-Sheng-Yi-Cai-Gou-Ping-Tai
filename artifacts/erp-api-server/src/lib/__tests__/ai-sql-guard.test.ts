import { describe, expect, it } from "vitest";
import { validateSelectOnly } from "../ai-sql-guard";

describe("validateSelectOnly", () => {
  it("一般查詢可以過", () => {
    expect(validateSelectOnly("select customer_name, total_amount from sales_orders limit 10").ok).toBe(true);
    expect(validateSelectOnly("with t as (select 1 as n) select n from t;").ok).toBe(true);
  });
  it("擋掉會切換公司的 set_config", () => {
    expect(validateSelectOnly("select set_config('app.tenant_id','2',true), 1").ok).toBe(false);
    expect(validateSelectOnly("with x as (select SET_CONFIG ('app.tenant_id','2',false)) select * from invoices").ok).toBe(false);
  });
  it("擋掉系統函式與系統表", () => {
    expect(validateSelectOnly("select pg_sleep(30)").ok).toBe(false);
    expect(validateSelectOnly("select pg_read_file('/etc/passwd')").ok).toBe(false);
    expect(validateSelectOnly("select * from information_schema.tables").ok).toBe(false);
  });
  it("擋掉不受公司隔離保護的表", () => {
    for (const t of ["tenants", "admin_users", "api_keys", "credit_transactions", "account_recovery_tokens", "tenant_integrations"]) {
      expect(validateSelectOnly(`select * from ${t}`).ok).toBe(false);
    }
  });
  it("擋掉寫入與多個敘述", () => {
    expect(validateSelectOnly("select 1; delete from invoices").ok).toBe(false);
    expect(validateSelectOnly("update invoices set status = 'Paid'").ok).toBe(false);
  });
});
