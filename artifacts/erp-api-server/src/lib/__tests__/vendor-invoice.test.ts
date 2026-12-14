import { describe, expect, it } from "vitest";
import { isAcceptableVendorInvoiceNumber, normalizeVendorInvoiceNumber, vendorInvoiceProblem } from "../vendor-invoice";

describe("付款單進項發票檢核", () => {
  it("整理號碼：去掉空白、連字號並轉大寫", () => {
    expect(normalizeVendorInvoiceNumber(" ab-1234 5678 ")).toBe("AB12345678");
  });
  it("統一發票與其他載有稅額的憑證可以過，亂填的不行", () => {
    expect(isAcceptableVendorInvoiceNumber("AB12345678")).toBe(true);
    expect(isAcceptableVendorInvoiceNumber("CX1234567890AB")).toBe(true);
    expect(isAcceptableVendorInvoiceNumber("1234")).toBe(false);
    expect(isAcceptableVendorInvoiceNumber("有發票")).toBe(false);
  });
  it("沒有稅額就不檢查", () => {
    expect(vendorInvoiceProblem({ amount: 1050, taxAmount: 0, invoiceNumber: "" })).toBeNull();
  });
  it("有稅額沒號碼、號碼格式錯、稅額超過 5% 都會被擋", () => {
    expect(vendorInvoiceProblem({ amount: 1050, taxAmount: 50, invoiceNumber: "" })).toMatch("要填發票號碼");
    expect(vendorInvoiceProblem({ amount: 1050, taxAmount: 50, invoiceNumber: "A123" })).toMatch("格式不對");
    expect(vendorInvoiceProblem({ amount: 1050, taxAmount: 200, invoiceNumber: "AB12345678" })).toMatch("超過");
    expect(vendorInvoiceProblem({ amount: 1050, taxAmount: 50, invoiceNumber: "AB12345678" })).toBeNull();
  });
});

import { suggestWithholding, withholdingFigures } from "../service-fees";
import { invoiceTaxTypeOf } from "../sales-order-tax";

describe("扣繳門檻跟著年度走", () => {
  it("和薪資規則用同一份年度數字", () => {
    expect(withholdingFigures(2026).salaryThreshold).toBe(90501);
    expect(withholdingFigures(2026).nhiSalaryThreshold).toBe(29500);
    expect(withholdingFigures(2027).nhiSalaryThreshold).toBe(30900);
  });
  it("兼職薪資未達起扣點不扣稅，達基本工資才扣補充保費", () => {
    const below = suggestWithholding({ incomeType: "50", amount: 89000, payeeType: "teacher", date: "2026-11-01" });
    expect(below.withholdingTax).toBe(0);
    expect(below.nhiSupplement).toBe(Math.round(89000 * 0.0211));
    expect(suggestWithholding({ incomeType: "50", amount: 30000, payeeType: "teacher", date: "2027-02-01" }).nhiSupplement).toBe(0);
  });
});

describe("發票稅別跟著銷貨單交易類型", () => {
  it("免稅、零稅率不當成應稅", () => {
    expect(invoiceTaxTypeOf("免稅")).toBe("exempt");
    expect(invoiceTaxTypeOf("零稅率")).toBe("zero_rated");
    expect(invoiceTaxTypeOf("營業稅")).toBe("taxable");
    expect(invoiceTaxTypeOf(null)).toBe("taxable");
  });
});

import { taxFields } from "../invoice-tax";

describe("發票稅額取整數元", () => {
  it("含稅 1,000 元拆成 952／48，不再有小數", () => {
    expect(taxFields(1000, 1, "taxable", 5, true)).toEqual({ totalAmount: 1000, netAmount: 952, taxAmount: 48 });
  });
  it("未稅 1,010 元的稅額是 51（四捨五入）", () => {
    const r = taxFields(1010, 1, "taxable", 5, false);
    expect(r.taxAmount).toBe(51);
    expect(r.totalAmount).toBe(1061);
  });
  it("免稅不拆稅", () => {
    expect(taxFields(1000, 1, "exempt", 0, true)).toEqual({ totalAmount: 1000, netAmount: 1000, taxAmount: 0 });
  });
});
