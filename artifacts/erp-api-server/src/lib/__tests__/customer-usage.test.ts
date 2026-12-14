import { describe, expect, it } from "vitest";
import { CUSTOMER_USAGE_TABLES, customerInUseMessage } from "../customer-usage";

describe("刪除客戶前的檢查", () => {
  it("訊息列出有哪些單、各幾張，並建議停用", () => {
    const message = customerInUseMessage([{ label: "銷貨單", count: 3 }, { label: "發票", count: 1 }]);
    expect(message).toContain("銷貨單 3 張、發票 1 張");
    expect(message).toContain("停用");
  });
  it("資料庫有外鍵的客戶單據都有檢查到", () => {
    const tables = CUSTOMER_USAGE_TABLES.map(t => t.table);
    for (const t of ["delivery_notes", "invoices", "opportunities", "payment_requests", "quotations", "sales_orders", "sales_returns", "work_orders"]) expect(tables).toContain(t);
  });
});
