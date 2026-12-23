import { describe, expect, it } from "vitest";
import { nextOrderStatus, stockShortages } from "../delivery-rules";

describe("銷貨單狀態跟著出貨走", () => {
  it("全部出完＝已完成，出一部分＝待出貨", () => {
    expect(nextOrderStatus("Confirmed", true, true)).toBe("Completed");
    expect(nextOrderStatus("Confirmed", false, true)).toBe("To Deliver");
  });
  it("一件都還沒出：已成立的單不會被退回草稿", () => {
    expect(nextOrderStatus("Confirmed", false, false)).toBe("Confirmed");
    expect(nextOrderStatus("To Deliver", false, false)).toBe("To Deliver");
    expect(nextOrderStatus("Draft", false, false)).toBe("Draft");
  });
  it("已完成的單，出貨單作廢後退成待出貨", () => {
    expect(nextOrderStatus("Completed", false, false)).toBe("To Deliver");
  });
});

describe("庫存夠不夠", () => {
  const stock = new Map([[1, { stock: 5, isVirtual: false }], [2, { stock: 0, isVirtual: true }], [3, { stock: 10, isVirtual: false }]]);
  it("數量超過庫存才列出來", () => {
    expect(stockShortages([{ itemId: 1, itemName: "氣球", quantity: 6 }, { itemId: 3, itemName: "打氣筒", quantity: 10 }], stock))
      .toEqual([{ itemId: 1, itemName: "氣球", need: 6, stock: 5 }]);
  });
  it("同一品項多行要加起來算", () => {
    expect(stockShortages([{ itemId: 1, itemName: "氣球", quantity: 3 }, { itemId: 1, itemName: "氣球", quantity: 3 }], stock)).toHaveLength(1);
    expect(stockShortages([{ itemId: 1, itemName: "氣球", quantity: 2 }, { itemId: 1, itemName: "氣球", quantity: 3 }], stock)).toHaveLength(0);
  });
  it("服務類品項不管庫存", () => {
    expect(stockShortages([{ itemId: 2, itemName: "課程", quantity: 99 }], stock)).toEqual([]);
    expect(stockShortages([{ itemId: 1, itemName: "氣球", quantity: 99, isVirtual: true }], stock)).toEqual([]);
  });
});
