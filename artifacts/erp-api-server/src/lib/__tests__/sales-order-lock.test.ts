import { describe, it, expect } from "vitest";
import { backToDraftBlocker, invoicedOrderBlocks, invoiceLockMessage } from "../sales-order-lock";

describe("已開發票的銷貨單鎖定", () => {
  it("任何欄位都不能改，備註也不行", () => {
    expect(invoicedOrderBlocks(["remarks"], undefined, "Confirmed")).toBe(true);
    expect(invoicedOrderBlocks(["items", "customerId"], undefined, "Draft")).toBe(true);
  });

  it("不能退回草稿或取消；往前推進的狀態可以", () => {
    expect(invoicedOrderBlocks([], "Draft", "Confirmed")).toBe(true);
    expect(invoicedOrderBlocks([], "Cancelled", "To Deliver")).toBe(true);
    expect(invoicedOrderBlocks([], "Confirmed", "Draft")).toBe(false);
    expect(invoicedOrderBlocks([], "To Deliver", "Confirmed")).toBe(false);
    expect(invoicedOrderBlocks([], "Completed", "To Deliver")).toBe(false);
  });

  it("沒有要改任何東西就不擋", () => {
    expect(invoicedOrderBlocks([], undefined, "Confirmed")).toBe(false);
    expect(invoicedOrderBlocks([], "Confirmed", "Confirmed")).toBe(false);
  });

  it("訊息列出發票號碼，太多只列前三張", () => {
    expect(invoiceLockMessage(["AB12345678"])).toContain("AB12345678");
    expect(invoiceLockMessage(["A", "B", "C", "D"])).toContain("A、B、C 等 4 張");
  });
});

describe("退回草稿", () => {
  it("沒有出貨單、發票、收款才可以退", () => {
    expect(backToDraftBlocker({ hasDelivery: false, hasInvoice: false, paid: 0 })).toBeNull();
  });
  it("有出貨單或發票就擋", () => {
    expect(backToDraftBlocker({ hasDelivery: true, hasInvoice: false, paid: 0 })).toContain("出貨單或發票");
    expect(backToDraftBlocker({ hasDelivery: false, hasInvoice: true, paid: 0 })).toContain("出貨單或發票");
  });
  it("已經收款就擋", () => {
    expect(backToDraftBlocker({ hasDelivery: false, hasInvoice: false, paid: 6800 })).toContain("已經收款");
  });
});
