import { describe, expect, it } from "vitest";
import { supplierBankFields } from "../supplier-bank";

describe("供應商匯款資料", () => {
  it("沒帶的欄位不動", () => {
    expect(supplierBankFields({ name: "某供應商" })).toEqual({});
  });
  it("去掉空白與連字號，存成純數字", () => {
    expect(supplierBankFields({ bankName: " 國泰世華 板橋分行 ", bankCode: "013-0017", bankAccountNumber: "0012 3456-7890" }))
      .toEqual({ bankName: "國泰世華 板橋分行", bankCode: "0130017", bankAccountNumber: "001234567890" });
  });
  it("空字串代表清掉", () => {
    expect(supplierBankFields({ bankName: "", bankCode: "", bankAccountNumber: null })).toEqual({ bankName: null, bankCode: null, bankAccountNumber: null });
  });
  it.each([
    [{ bankCode: "13" }, "銀行代碼"],
    [{ bankCode: "01300" }, "銀行代碼"],
    [{ bankCode: "abc" }, "銀行代碼"],
    [{ bankAccountNumber: "12A456" }, "匯款帳號"],
    [{ bankAccountNumber: "123" }, "匯款帳號"],
  ])("格式不對會擋 %#", (body, message) => {
    expect(supplierBankFields(body)).toContain(message);
  });
});
