import { describe, expect, it } from "vitest";
import { accountingFieldsChanged, feeEditOf, type FeeCurrent } from "../service-fee-edit";

const current: FeeCurrent = {
  description: "十一月鑽石", salesOrderId: null, projectId: 200, departmentId: 3, serviceDate: "2026-11-30",
  hours: null, rate: null, amount: 30206, incomeType: "50", withholdingTax: 0, nhiSupplement: 637,
};

describe("服務費修改", () => {
  it("沒送的欄位維持原值", () => {
    expect(feeEditOf({}, current)).toEqual(current);
  });
  it("只改備註、時數：不動帳", () => {
    const next = feeEditOf({ description: " 十一月鑽石（補充） ", hours: "2" }, current);
    expect(next.description).toBe("十一月鑽石（補充）");
    expect(next.hours).toBe(2);
    expect(accountingFieldsChanged(current, next)).toBe(false);
  });
  it("改金額、日期、專案、部門、代扣：都算動到帳", () => {
    for (const patch of [{ amount: 30000 }, { serviceDate: "2026-12-01" }, { projectId: 201 }, { departmentId: "" }, { withholdingTax: 100 }, { nhiSupplement: 0 }, { incomeType: "9A" }]) {
      expect(accountingFieldsChanged(current, feeEditOf(patch, current))).toBe(true);
    }
  });
  it("亂填的金額、日期、專案不會寫進去", () => {
    const next = feeEditOf({ amount: "abc", serviceDate: "12/01", projectId: 0 }, current);
    expect(next.amount).toBe(30206);
    expect(next.serviceDate).toBe("2026-11-30");
    expect(next.projectId).toBe(200);
  });
});
