import { describe, it, expect } from "vitest";
import { parseSubstituteInput, substituteStage } from "../substitute-stage";

describe("代課代收代付", () => {
  it("依收款單、付款單有沒有連上，算出走到哪一步", () => {
    expect(substituteStage({})).toBe("waiting");
    expect(substituteStage({ receiptVoucherId: 5 })).toBe("received");
    expect(substituteStage({ receiptVoucherId: 5, paymentVoucherId: 9 })).toBe("done");
    expect(substituteStage({ paymentVoucherId: 9, receiptVoucherId: null })).toBe("paid_first");
  });

  it("登記內容要完整，兩位老師不能相同", () => {
    const ok = { salesOrderId: 3, originalTeacherId: 1, substituteTeacherId: 2, classDate: "2026-12-01", amount: "900", note: "  三年級  " };
    expect(parseSubstituteInput(ok)).toEqual({ value: { salesOrderId: 3, originalTeacherId: 1, substituteTeacherId: 2, classDate: "2026-12-01", amount: 900, companyFee: 0, note: "三年級" } });
    expect(parseSubstituteInput({ ...ok, companyFee: "100" })).toMatchObject({ value: { amount: 900, companyFee: 100 } });
    expect(parseSubstituteInput({ ...ok, companyFee: 900 })).toHaveProperty("error");
    expect(parseSubstituteInput({ ...ok, companyFee: -1 })).toHaveProperty("error");
    expect(parseSubstituteInput({ ...ok, substituteTeacherId: 1 })).toHaveProperty("error");
    expect(parseSubstituteInput({ ...ok, amount: 0 })).toHaveProperty("error");
    expect(parseSubstituteInput({ ...ok, classDate: "12/1" })).toHaveProperty("error");
    expect(parseSubstituteInput({ ...ok, salesOrderId: "" })).toHaveProperty("error");
  });
});
