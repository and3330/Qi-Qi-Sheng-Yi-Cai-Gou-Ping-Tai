import { describe, expect, it } from "vitest";
import { applyOrderTax, enteredLinesOf, isTaxableOrder } from "./sales-order-tax";

describe("銷貨單營業稅", () => {
  it("免稅、零稅率不算稅；營業稅或沒填要算", () => {
    expect(isTaxableOrder("免稅")).toBe(false);
    expect(isTaxableOrder("零稅率")).toBe(false);
    expect(isTaxableOrder("營業稅")).toBe(true);
    expect(isTaxableOrder(null)).toBe(true);
  });

  it("稅內：總額不變，拆出未稅與稅額", () => {
    const r = applyOrderTax([{ itemName: "A", quantity: 1, rate: 9690 }], { taxable: true, taxIncluded: true });
    expect(r.total).toBe(9690);
    expect(r.tax).toBe(461); // 9690 − round(9690 ÷ 1.05 = 9228.57) = 9690 − 9229
    expect(r.net).toBe(9229);
    expect(r.items[0]).toMatchObject({ itemName: "A", rate: 9690, amount: 9690, netAmount: 9229, taxAmount: 461 });
  });

  it("稅外：單價未稅，外加 5%，存的 rate 是含稅單價", () => {
    const r = applyOrderTax([{ quantity: 2, rate: 100 }], { taxable: true, taxIncluded: false });
    expect(r).toMatchObject({ total: 210, net: 200, tax: 10 });
    expect(r.items[0]).toMatchObject({ rate: 105, amount: 210, untaxedRate: 100, netAmount: 200, taxAmount: 10 });
  });

  it("稅外遇到除不盡的含稅單價：小計仍是整數，單價留到小數四位", () => {
    const r = applyOrderTax([{ quantity: 3, rate: 33 }], { taxable: true, taxIncluded: false });
    expect(r).toMatchObject({ net: 99, tax: 5, total: 104 });
    expect(r.items[0].rate).toBe(34.6667);
  });

  it("多行：各行稅額相加等於整張單的稅額（尾差補在最大的一行）", () => {
    const lines = [{ quantity: 1, rate: 10 }, { quantity: 1, rate: 10 }, { quantity: 1, rate: 10 }];
    // 稅外：未稅 30，整張稅 round(1.5)=2；各行各 round(0.5)=1 → 合計 3，要扣回 1
    const out = applyOrderTax(lines, { taxable: true, taxIncluded: false });
    expect(out.tax).toBe(2);
    expect(out.items.reduce((s, l) => s + (l.taxAmount ?? 0), 0)).toBe(2);
    expect(out.items.reduce((s, l) => s + l.amount, 0)).toBe(out.total);
    expect(out.total).toBe(32);
    // 稅內：含稅 30，未稅 round(28.57)=29，稅 1
    const inc = applyOrderTax(lines, { taxable: true, taxIncluded: true });
    expect(inc).toMatchObject({ total: 30, tax: 1, net: 29 });
    expect(inc.items.reduce((s, l) => s + (l.taxAmount ?? 0), 0)).toBe(1);
    expect(inc.items.reduce((s, l) => s + (l.netAmount ?? 0), 0)).toBe(29);
  });

  it("免稅：不帶稅額欄位，並清掉舊的稅額", () => {
    const r = applyOrderTax([{ quantity: 2, rate: 50, taxAmount: 5, netAmount: 95, untaxedRate: 47.5 } as any], { taxable: false, taxIncluded: true });
    expect(r).toMatchObject({ total: 100, tax: 0 });
    expect(r.items[0]).toEqual({ quantity: 2, rate: 50, amount: 100 });
  });

  it("重算時還原輸入的單價：稅外用未稅單價，稅內用含稅單價", () => {
    const stored = applyOrderTax([{ quantity: 3, rate: 33 }], { taxable: true, taxIncluded: false }).items;
    expect(enteredLinesOf(stored, false)[0].rate).toBe(33);
    expect(enteredLinesOf(stored, true)[0].rate).toBe(34.6667);
    // 稅外存起來再重算，結果不變
    expect(applyOrderTax(enteredLinesOf(stored, false), { taxable: true, taxIncluded: false }).items).toEqual(stored);
    expect(enteredLinesOf(null, true)).toEqual([]);
  });
});
